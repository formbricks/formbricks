import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { prepare } from "../../apps/web/scripts/docker/formbricks-authzed-prepare.mjs";

const acknowledgements = ["--backup-confirmed", "--writers-stopped"];
const privateValue = "token-database-password-relationship-id";

interface TStub {
  /** The step that fails, named as in `steps` below. */
  failStep?: string;
  /** The step that runs out its time. */
  timeoutStep?: string;
  /** Extra output of every step, on stdout and stderr. */
  stubOutput?: string;
  /** What the failing step prints last. */
  stubResult?: string;
  /** The step during which the container is stopped. */
  interruptStep?: string;
}

// Stands in for the step runner: records each step and its limit, and prints a private value on both
// streams, as a real migration or SDK error might.
const execute = async (args = acknowledgements, env: Record<string, string> = {}, stub: TStub = {}) => {
  const trace: string[] = [];
  const limits: number[] = [];
  const environments: NodeJS.ProcessEnv[] = [];
  const run = async (
    command: string,
    stepArgs: string[],
    options: { timeoutSeconds: number; capture: string; env: NodeJS.ProcessEnv; cwd: string }
  ) => {
    expect(command).toBe(process.execPath);
    expect(options.cwd).toBe("/home/nextjs/");
    // The operator CLI's steps are named by their arguments, the others by their script.
    const [script, ...rest] = stepArgs;
    const name = script === "/home/nextjs/authzed-cli/index.mjs" ? rest.join(" ") : script;
    trace.push(name);
    limits.push(options.timeoutSeconds);
    environments.push(options.env);
    if (name === stub.interruptStep) {
      return { exitCode: 143, timedOut: false, interruptedBy: "SIGTERM", output: "" };
    }
    // What the step runner hands back: stdout, plus stderr only when asked for both, and nothing uncaptured.
    const failed = name === stub.failStep;
    const stdout = [privateValue, failed ? stub.stubResult : undefined];
    const stderr = [privateValue, stub.stubOutput];
    const captured = { stdout, both: [...stdout, ...stderr] }[options.capture] ?? [];
    const output = captured.filter(Boolean).join("\n");
    if (name === stub.timeoutStep) return { exitCode: 124, timedOut: true, interruptedBy: undefined, output };
    return { exitCode: failed ? 1 : 0, timedOut: false, interruptedBy: undefined, output };
  };
  const { exitCode, result } = await prepare(
    args,
    { AUTHZED_ENABLED: "true", AUTHZED_CONSISTENCY: "fully_consistent", ...env },
    run,
    "/home/nextjs/"
  );
  const stdout = JSON.stringify(result) ?? "";
  expect(stdout).not.toContain(privateValue);
  return { status: exitCode, output: result, stdout, trace, limits, environments };
};

describe("maintenance-only preparation", () => {
  test.each(
    [[], ["--backup-confirmed"], ["--writers-stopped"], [...acknowledgements, "--unknown"]].map((args) => ({
      args,
    }))
  )("requires acknowledgements and recognized arguments before running commands: $args", async ({ args }) => {
    const result = await execute(args);
    expect(result.status).toBe(2);
    expect(result.trace).toEqual([]);
    expect(result.output).not.toHaveProperty("restartRequired");
  });

  test.each(["", "sha256:invalid", "sha256:" + "g".repeat(64), "token-secret"])(
    "rejects invalid digest %s",
    async (digest) => {
      const result = await execute([...acknowledgements, "--expected-current-digest", digest]);
      expect(result.status).toBe(2);
      expect(result.trace).toEqual([]);
      expect(result.output?.code).toBe("upgrade_invalid_arguments");
    }
  );

  test.each([
    { env: { AUTHZED_ENABLED: "false" }, variable: "AUTHZED_ENABLED" },
    { env: { AUTHZED_ENABLED: "" }, variable: "AUTHZED_ENABLED" },
    { env: { AUTHZED_CONSISTENCY: "minimize_latency" }, variable: "AUTHZED_CONSISTENCY" },
  ])("rejects incompatible authorization before migrations, naming $variable", async ({ env, variable }) => {
    const result = await execute(acknowledgements, env);
    expect(result.status).toBe(2);
    expect(result.trace).toEqual([]);
    expect(result.output).toEqual({
      status: "blocked",
      code: "upgrade_configuration_invalid",
      variables: [variable],
    });
  });

  test("names the variables the environment check rejects, and nothing else of its output", async () => {
    // The validator's real shape: one "  - NAME: message" line per variable, then the issues it threw.
    const validatorOutput = [
      "Invalid environment variables:",
      "  - REDIS_URL: REDIS_URL is required for caching, rate limiting, and audit logging",
      "  - ENCRYPTION_KEY: Invalid input",
      "  issues: [ { path: 'ENCRYPTION_KEY', message: 'Invalid input' } ]",
    ].join("\n");
    const result = await execute(
      acknowledgements,
      {},
      { failStep: "/home/nextjs/validate-env.mjs", stubOutput: validatorOutput }
    );

    expect(result.status).toBe(2);
    expect(result.trace).toEqual(["/home/nextjs/validate-env.mjs"]);
    expect(result.output).toEqual({
      status: "blocked",
      code: "upgrade_configuration_invalid",
      variables: ["ENCRYPTION_KEY", "REDIS_URL"],
    });
    expect(result.stdout).not.toContain("Invalid input");
  });

  const steps = [
    ["/home/nextjs/validate-env.mjs", "upgrade_configuration_invalid"],
    ["health", "upgrade_spicedb_unhealthy"],
    ["/home/nextjs/packages/database/dist/scripts/apply-migrations.js", "upgrade_database_migration_failed"],
    ["upgrade prepare", "upgrade_graph_not_ready"],
    ["upgrade check", "upgrade_verification_failed"],
  ];

  test.each(steps)("stops after %s fails, without restarting workloads", async (step, code) => {
    const result = await execute(acknowledgements, {}, { failStep: step });
    expect(result.status).toBe(2);
    expect(result.output).toEqual({ status: "blocked", code });
    expect(result.trace).toEqual(
      steps.slice(0, steps.findIndex(([command]) => command === step) + 1).map(([command]) => command)
    );
  });

  // ENG-4039: EU Cloud's graph step ran out its 30 minutes and reported only `upgrade_graph_not_ready`, which
  // read as drift in a graph a check a minute later found clean.
  test("reports a step that ran out its time as a timeout", async () => {
    const result = await execute(acknowledgements, {}, { timeoutStep: "upgrade prepare" });
    expect(result.status).toBe(2);
    expect(result.output).toEqual({
      status: "blocked",
      code: "upgrade_graph_not_ready",
      reason: "timeout",
      timeoutSeconds: 5400,
    });
    expect(result.trace).toEqual(steps.slice(0, 4).map(([step]) => step));
  });

  test("a timeout blocks subsequent steps", async () => {
    const result = await execute(acknowledgements, {}, { timeoutStep: "health" });
    expect(result.status).toBe(2);
    expect(result.trace).toEqual(steps.slice(0, 2).map(([step]) => step));
    expect(result.output).toMatchObject({ code: "upgrade_spicedb_unhealthy", reason: "timeout" });
  });

  test("reports an environment check that ran out its time as a timeout, not as invalid variables", async () => {
    const result = await execute(acknowledgements, {}, { timeoutStep: "/home/nextjs/validate-env.mjs" });
    expect(result.status).toBe(2);
    expect(result.trace).toEqual([steps[0][0]]);
    expect(result.output).toEqual({
      status: "blocked",
      code: "upgrade_configuration_invalid",
      reason: "timeout",
      timeoutSeconds: 5400,
    });
  });

  test("applies the configured limit to every step", async () => {
    expect((await execute()).limits).toEqual(Array(steps.length).fill(5400));
    const result = await execute(acknowledgements, {
      FORMBRICKS_AUTHZED_PREPARE_STEP_TIMEOUT_SECONDS: "7200",
    });
    expect(result.status).toBe(0);
    expect(result.limits).toEqual(Array(steps.length).fill(7200));
  });

  test.each(["0", "59", "86401", "3600s", "1e4", "-1"])(
    "rejects step limit %j before running any step",
    async (limit) => {
      const result = await execute(acknowledgements, {
        FORMBRICKS_AUTHZED_PREPARE_STEP_TIMEOUT_SECONDS: limit,
      });
      expect(result.status).toBe(2);
      expect(result.trace).toEqual([]);
      expect(result.output).toEqual({
        status: "blocked",
        code: "upgrade_configuration_invalid",
        variables: ["FORMBRICKS_AUTHZED_PREPARE_STEP_TIMEOUT_SECONDS"],
      });
    }
  );

  test("carries the command's own error code and retryable flag, and nothing else of its output", async () => {
    const result = await execute(
      acknowledgements,
      {},
      {
        failStep: "upgrade prepare",
        stubResult: '{"code":"authzed_unavailable","retryable":true,"status":"failed"}',
      }
    );
    expect(result.status).toBe(2);
    expect(result.output).toEqual({
      status: "blocked",
      code: "upgrade_graph_not_ready",
      cause: "authzed_unavailable",
      retryable: true,
    });
  });

  test.each([
    '{"code":"token-database-password-relationship-id","retryable":"yes","status":"failed"}',
    '{"code":"authzed_unavailable\\",\\"injected\\":\\"x","status":"failed"}',
    "authzed_unavailable retryable true",
  ])("ignores a result line outside the closed patterns: %s", async (line) => {
    const result = await execute(acknowledgements, {}, { failStep: "upgrade prepare", stubResult: line });
    expect(result.status).toBe(2);
    expect(result.output).toEqual({ status: "blocked", code: "upgrade_graph_not_ready" });
  });

  test("reuses migrations and aggregate-only preparation in order; successful preparation does not start v6", async () => {
    const result = await execute();
    expect(result.status).toBe(0);
    expect(result.trace).toEqual(steps.map(([step]) => step));
    expect(result.output).toEqual({ status: "prepared", code: "upgrade_prepared", restartRequired: true });
  });

  test("passes only the reviewed digest to schema preparation", async () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const result = await execute([...acknowledgements, "--expected-current-digest", digest]);
    expect(result.status).toBe(0);
    expect(result.trace[3]).toBe(`upgrade prepare --expected-current-digest ${digest}`);
    expect(result.stdout).not.toContain(digest);
  });

  test("runs every step quietly, in production mode", async () => {
    const { environments } = await execute(acknowledgements, { LOG_LEVEL: "debug" });
    expect(environments).toHaveLength(steps.length);
    for (const environment of environments) {
      expect(environment).toMatchObject({ LOG_LEVEL: "fatal", NODE_ENV: "production" });
    }
  });

  test("ends without a result, and runs nothing more, when the container is stopped during a step", async () => {
    const result = await execute(acknowledgements, {}, { interruptStep: "health" });

    expect(result.status).toBe(143);
    expect(result.output).toBeUndefined();
    expect(result.trace).toEqual(steps.slice(0, 2).map(([step]) => step));
  });

  test("prints only the sanitized result through the image link even when steps write to both streams", () => {
    const directory = mkdtempSync(join(tmpdir(), "formbricks-maintenance-"));
    try {
      const scripts = fileURLToPath(new URL("../../apps/web/scripts/docker/", import.meta.url));
      const bin = join(directory, "bin");
      mkdirSync(bin);
      for (const file of ["formbricks-authzed-prepare.mjs", "run-step.mjs"]) {
        cpSync(join(scripts, file), join(bin, file));
      }
      const link = join(directory, "formbricks-authzed-prepare");
      symlinkSync(join(bin, "formbricks-authzed-prepare.mjs"), link);
      const migration = "packages/database/dist/scripts/apply-migrations.js";
      for (const file of ["validate-env.mjs", "authzed-cli/index.mjs", migration]) {
        const path = join(directory, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          `console.log("${privateValue}"); console.error("${privateValue}"); process.exitCode = ${file === migration ? 1 : 0};`
        );
      }
      const result = spawnSync(process.execPath, [link, ...acknowledgements], {
        encoding: "utf8",
        env: { AUTHZED_ENABLED: "true", AUTHZED_CONSISTENCY: "fully_consistent" },
        timeout: 10_000,
      });

      expect(result.status).toBe(2);
      expect(result.stderr).toBe("");
      expect(result.stdout.trim().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toEqual({
        status: "blocked",
        code: "upgrade_database_migration_failed",
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
