import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runStep } from "../../apps/web/scripts/docker/run-step.mjs";
import { migrate, start } from "../../apps/web/scripts/docker/start.mjs";

// The image has no shell (ENG-7336), so its CMD and `formbricks-migrate` are Node scripts. These tests run
// them as the image does: from a `bin` directory beside the scripts they start, each of which is a stub here
// that records its call.

const scripts = fileURLToPath(new URL("../../apps/web/scripts/docker/", import.meta.url));
const validate = "validate-env.mjs";
const migrations = "packages/database/dist/scripts/apply-migrations.js";
const samlSetup = "packages/database/dist/scripts/create-saml-database.js";
const server = "apps/web/online-server.js";
const directories: string[] = [];

const stub = (name: string) => `
const { appendFileSync } = require("node:fs");
if (process.env.HANG_STEP === ${JSON.stringify(name)}) {
  process.on("SIGTERM", () => { appendFileSync(process.env.TRACE, "terminated ${name}\\n"); process.exit(0); });
  setInterval(() => {}, 1000);
}
appendFileSync(process.env.TRACE, [${JSON.stringify(name)}, ...process.argv.slice(2)].join(" ") + " NODE_ENV=" + process.env.NODE_ENV + " cwd=" + process.cwd() + "\\n");
if (process.env.FAIL_STEP === ${JSON.stringify(name)}) process.exit(Number(process.env.FAIL_EXIT || 1));
`;

const createImageRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "formbricks-entrypoints-"));
  directories.push(root);
  mkdirSync(join(root, "bin"));
  for (const file of ["start.mjs", "formbricks-migrate.mjs", "run-step.mjs"]) {
    cpSync(join(scripts, file), join(root, "bin", file));
  }
  for (const name of [validate, migrations, samlSetup, server]) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    // The stub is CommonJS; the validator is an ES module in the image, so it gets a module that loads it.
    writeFileSync(join(root, name.replace(/\.mjs$/, ".cjs")), stub(name));
    if (name.endsWith(".mjs"))
      writeFileSync(join(root, name), `import "./${name.replace(/\.mjs$/, ".cjs")}";`);
  }
  writeFileSync(join(root, "trace"), "");
  return root;
};

interface TRun {
  status: number | null;
  stdout: string;
  stderr: string;
  trace: string[];
}

const runEntryPoint = (
  root: string,
  entryPoint: string,
  env: Record<string, string> = {},
  onStarted?: (child: ReturnType<typeof spawn>, readTrace: () => string[]) => void,
  args: string[] = []
) =>
  new Promise<TRun>((resolve, reject) => {
    const readTrace = () => readFileSync(join(root, "trace"), "utf8").trim().split("\n").filter(Boolean);
    // Started from another directory: the scripts must not depend on the image's WORKDIR.
    const child = spawn(process.execPath, [entryPoint, ...args], {
      cwd: tmpdir(),
      env: { PATH: process.env.PATH, TRACE: join(root, "trace"), NODE_ENV: "test", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (status) => {
      resolve({ status, stdout, stderr, trace: readTrace() });
    });
    onStarted?.(child, readTrace);
  });

// What each stub appends after its name: the mode it ran in and where.
const ranIn = (root: string) => `NODE_ENV=production cwd=${root}`;

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the image's CMD", () => {
  test("validates the server environment, migrates, sets up SAML and loads the server, in production mode", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/start.mjs"));

    expect(result.status).toBe(0);
    expect(result.trace).toEqual([
      `${validate} --server ${ranIn(root)}`,
      `${migrations} ${ranIn(root)}`,
      `${samlSetup} ${ranIn(root)}`,
      // Loaded into the launcher itself, so it keeps the launcher's working directory.
      `${server} NODE_ENV=production cwd=${tmpdir()}`,
    ]);
    expect(result.stdout).toContain("Using timeout (300 seconds) for database migration");
    expect(result.stdout).toContain("Using timeout (60 seconds) for SAML database setup");
    expect(result.stdout).toContain("Starting Next.js server");
  });

  test("leaves the migrations to a migration job when SKIP_STARTUP_MIGRATION is true", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/start.mjs"), { SKIP_STARTUP_MIGRATION: "true" });

    expect(result.status).toBe(0);
    expect(result.trace.map((line) => line.split(" ")[0])).toEqual([validate, samlSetup, server]);
    expect(result.stdout).toContain("Skipping startup migrations");
  });

  test("stops with the validator's status before any database work", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/start.mjs"), {
      FAIL_STEP: validate,
      FAIL_EXIT: "3",
    });

    expect(result.status).toBe(3);
    expect(result.trace).toEqual([`${validate} --server ${ranIn(root)}`]);
    expect(result.stdout).not.toContain("Running database migrations");
  });

  test.each([
    { step: migrations, name: "database migration", after: [validate, migrations] },
    { step: samlSetup, name: "SAML database setup", after: [validate, migrations, samlSetup] },
  ])("does not start the server when the $name fails", async ({ step, name, after }) => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/start.mjs"), {
      FAIL_STEP: step,
      FAIL_EXIT: "124",
    });

    expect(result.status).toBe(1);
    expect(result.trace.map((line) => line.split(" ")[0])).toEqual(after);
    expect(result.stdout).toContain(`❌ ${name} failed or timed out`);
  });

  test("passes a stop signal on to the running step and starts nothing after it", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(
      root,
      join(root, "bin/start.mjs"),
      { HANG_STEP: migrations },
      (child, readTrace) => {
        const poll = setInterval(() => {
          if (!readTrace().some((line) => line.startsWith(migrations))) return;
          clearInterval(poll);
          child.kill("SIGTERM");
        }, 20);
      }
    );

    expect(result.status).toBe(143);
    expect(result.trace.map((line) => line.split(" ")[0])).toEqual([validate, migrations, "terminated"]);
  });
});

describe("the limits on the database steps", () => {
  // The limits are minutes long, so they are read off the step runner instead of waited for.
  const record = () => {
    const limits: Record<string, number | undefined> = {};
    const run = async (_command: string, args: string[], options: { timeoutSeconds?: number }) => {
      limits[args[0]] = options.timeoutSeconds;
      return { exitCode: 0, timedOut: false, interruptedBy: undefined, output: "" };
    };
    return { limits, run };
  };

  test("the CMD gives the migrations 300 seconds, the SAML setup 60 and the validation no limit", async () => {
    const root = `${createImageRoot()}/`;
    // start() loads the server into this process: an empty one stands in for it.
    writeFileSync(join(root, server), "");
    const { limits, run } = record();

    await start({ root, env: {}, run });

    expect(limits).toEqual({
      [`${root}${validate}`]: undefined,
      [`${root}${migrations}`]: 300,
      [`${root}${samlSetup}`]: 60,
    });
  });

  test("formbricks-migrate gives the migrations 300 seconds", async () => {
    const { limits, run } = record();

    await migrate({ root: "/home/nextjs/", env: {}, run });

    expect(limits).toEqual({
      "/home/nextjs/validate-env.mjs": undefined,
      [`/home/nextjs/${migrations}`]: 300,
    });
  });
});

describe("formbricks-migrate", () => {
  test("validates without the server-only checks, then migrates, through the /usr/local/bin link", async () => {
    const root = createImageRoot();
    // The image links the command into /usr/local/bin; Node must still find the scripts beside the real file.
    const link = join(root, "formbricks-migrate");
    symlinkSync(join(root, "bin/formbricks-migrate.mjs"), link);
    const result = await runEntryPoint(root, link);

    expect(result.status).toBe(0);
    expect(result.trace).toEqual([`${validate} ${ranIn(root)}`, `${migrations} ${ranIn(root)}`]);
  });

  test("refuses an argument, as the shell command of the service it replaced was, without migrating", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/formbricks-migrate.mjs"), {}, undefined, [
      "node packages/database/dist/scripts/apply-migrations.js",
    ]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("formbricks-migrate takes no arguments");
    expect(readFileSync(join(root, "trace"), "utf8")).toBe("");
  });

  test("does not migrate an invalid environment", async () => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/formbricks-migrate.mjs"), {
      FAIL_STEP: validate,
    });

    expect(result.status).toBe(1);
    expect(result.trace.map((line) => line.split(" ")[0])).toEqual([validate]);
  });

  test.each([1, 7, 124])("preserves migration exit status %i for Compose", async (status) => {
    const root = createImageRoot();
    const result = await runEntryPoint(root, join(root, "bin/formbricks-migrate.mjs"), {
      FAIL_STEP: migrations,
      FAIL_EXIT: String(status),
    });

    expect(result.status).toBe(status);
    expect(result.stdout).toContain("❌ database migration failed or timed out after 300 seconds");
  });
});

describe("the step runner", () => {
  const node = (source: string) => [process.execPath, ["-e", source]] as const;

  test("ends a step at its limit and reports the timeout", async () => {
    const result = await runStep(...node("setInterval(() => {}, 1000)"), {
      timeoutSeconds: 0.2,
      capture: "stdout",
    });

    expect(result).toMatchObject({ exitCode: 124, timedOut: true });
  });

  test("kills a step that ignores SIGTERM after the grace period", async () => {
    const trace = join(createImageRoot(), "trace");
    const source = `
      const record = (value) => require("node:fs").appendFileSync(process.env.TRACE, value);
      process.on("SIGTERM", () => record("terminated"));
      record("ready");
      setInterval(() => {}, 1000);
    `;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = runStep(...node(source), { timeoutSeconds: 300, env: { TRACE: trace } });
      await vi.waitFor(() => expect(readFileSync(trace, "utf8")).toBe("ready"));
      vi.advanceTimersByTime(300_000);
      await vi.waitFor(() => expect(readFileSync(trace, "utf8")).toBe("readyterminated"));
      vi.advanceTimersByTime(10_000);
      expect(await result).toMatchObject({ exitCode: 124, timedOut: true });
    } finally {
      vi.runAllTimers();
      vi.useRealTimers();
    }
  });

  test("reports the shell exit status when a step is killed", async () => {
    const result = await runStep(...node('process.kill(process.pid, "SIGKILL")'));
    expect(result).toMatchObject({ exitCode: 137, timedOut: false });
  });

  test("returns the captured streams and the step's own status", async () => {
    const source = "console.log('out'); console.error('err'); process.exit(7)";

    expect(await runStep(...node(source), { capture: "stdout" })).toMatchObject({
      exitCode: 7,
      timedOut: false,
      output: "out\n",
    });
    const both = await runStep(...node(source), { capture: "both" });
    expect(both.output.split("\n").filter(Boolean).sort()).toEqual(["err", "out"]);
  });

  test("keeps a step's error output off its own, unless it is captured too", async () => {
    // Run in a process of its own, whose stderr is what an operator's log would hold.
    const runner = (capture: string) => `
      import { runStep } from ${JSON.stringify(new URL("../../apps/web/scripts/docker/run-step.mjs", import.meta.url).href)};
      const result = await runStep(process.execPath, ["-e", "console.error('secret')"], { capture: "${capture}" });
      console.log(JSON.stringify(result.output));
    `;
    const viaNode = (capture: string) =>
      runStep(process.execPath, ["--input-type=module", "-e", runner(capture)], { capture: "both" });

    expect((await viaNode("stdout")).output).toBe('""\n');
    expect((await viaNode("both")).output).toBe('"secret\\n"\n');
  });

  test("reports a command that cannot start as 127", async () => {
    const result = await runStep(join(tmpdir(), "formbricks-missing-command"), [], { capture: "both" });

    expect(result).toMatchObject({ exitCode: 127, timedOut: false });
  });
});
