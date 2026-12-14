#!/usr/local/bin/node
import { fileURLToPath } from "node:url";
import { isMain, runStep, signalExitCode } from "./run-step.mjs";

// Explicit maintenance-only entry point; never invoked by normal container startup.
//
// It prints exactly one JSON line. Raw migration or SDK output never reaches it: operators can run the
// individual commands in a restricted session to diagnose a stable step failure.

/** The image's /home/nextjs: this script lives in its `bin` directory. */
const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const DEFAULT_STEP_TIMEOUT_SECONDS = "5400";

const blocked = (code, fields = {}) => ({ exitCode: 2, result: { status: "blocked", code, ...fields } });

const parseArguments = (args) => {
  const parsed = { backup: false, writers: false, digest: "" };
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--backup-confirmed") parsed.backup = true;
    else if (args[index] === "--writers-stopped") parsed.writers = true;
    else if (args[index] === "--expected-current-digest" && args[index + 1]) parsed.digest = args[++index];
    else return undefined;
  }
  if (parsed.digest && !/^sha256:[a-f0-9]{64}$/.test(parsed.digest)) return undefined;
  return parsed;
};

/** The validator lists each invalid variable as "  - NAME: message". Only the names are reported. */
const invalidVariables = (output) =>
  [...new Set([...output.matchAll(/^ *- ([A-Z][A-Z0-9_]*):/gm)].map(([, name]) => name))].sort();

/**
 * A formbricks-authzed command ends with its own sanitized JSON line. Only its error code and retryable
 * flag are copied, each matched against a closed pattern, so nothing else of the output reaches the logs.
 */
const failureFields = (output) => {
  const last = output.split("\n").findLast((line) => line.startsWith("{")) ?? "";
  const cause = /"code":"(authzed_[a-z_]{1,48})"/.exec(last)?.[1];
  const retryable = /"retryable":(true|false)[,}]/.exec(last)?.[1];
  return { ...(cause && { cause }), ...(retryable && { retryable: retryable === "true" }) };
};

/**
 * Runs the preparation and returns the exit code with the one result to print. `run` is the step runner
 * (`runStep`), a parameter so the tests can stand in for the image's commands.
 */
export async function prepare(args, env, run = runStep, root = defaultRoot) {
  const parsed = parseArguments(args);
  if (!parsed) return blocked("upgrade_invalid_arguments");
  if (!parsed.backup || !parsed.writers) return blocked("upgrade_maintenance_required");

  if (env.AUTHZED_ENABLED !== "true" && env.AUTHZED_ENABLED !== "1") {
    return blocked("upgrade_configuration_invalid", { variables: ["AUTHZED_ENABLED"] });
  }
  if (env.AUTHZED_CONSISTENCY !== "fully_consistent") {
    return blocked("upgrade_configuration_invalid", { variables: ["AUTHZED_CONSISTENCY"] });
  }

  // Each step's limit. The graph step rewrites every organization, so its runtime grows with the instance:
  // EU Cloud needed about 35 minutes for ~51k organizations processed one at a time. They now run several at
  // once (ENG-4038). That figure is a reference, not a bound: operators size the limit from a timed rehearsal.
  const limit = env.FORMBRICKS_AUTHZED_PREPARE_STEP_TIMEOUT_SECONDS || DEFAULT_STEP_TIMEOUT_SECONDS;
  const timeoutSeconds = Number(limit);
  if (!/^[1-9][0-9]{0,4}$/.test(limit) || timeoutSeconds < 60 || timeoutSeconds > 86400) {
    return blocked("upgrade_configuration_invalid", {
      variables: ["FORMBRICKS_AUTHZED_PREPARE_STEP_TIMEOUT_SECONDS"],
    });
  }

  const stepEnv = { ...env, LOG_LEVEL: "fatal", NODE_ENV: "production" };
  // Returns what blocks the upgrade, or nothing when the step succeeded.
  const step = async (code, script, stepArgs, describeFailure, capture = "stdout") => {
    const result = await run(process.execPath, [`${root}${script}`, ...stepArgs], {
      timeoutSeconds,
      capture,
      env: stepEnv,
      cwd: root,
    });
    if (result.interruptedBy) return { exitCode: signalExitCode(result.interruptedBy) };
    if (result.exitCode === 0) return undefined;
    // ENG-4039: a step that ran out its time must not read as a failure of what it checks.
    if (result.timedOut) return blocked(code, { reason: "timeout", timeoutSeconds });
    return blocked(code, describeFailure(result.output));
  };
  const authzed = (code, ...stepArgs) => step(code, "authzed-cli/index.mjs", stepArgs, failureFields);

  const failure =
    (await step(
      "upgrade_configuration_invalid",
      "validate-env.mjs",
      [],
      (output) => {
        const variables = invalidVariables(output);
        return variables.length > 0 ? { variables } : {};
      },
      "both"
    )) ??
    (await authzed("upgrade_spicedb_unhealthy", "health")) ??
    (await step(
      "upgrade_database_migration_failed",
      "packages/database/dist/scripts/apply-migrations.js",
      [],
      failureFields
    )) ??
    (await authzed(
      "upgrade_graph_not_ready",
      "upgrade",
      "prepare",
      ...(parsed.digest ? ["--expected-current-digest", parsed.digest] : [])
    )) ??
    (await authzed("upgrade_verification_failed", "upgrade", "check"));
  if (failure) return failure;

  // Workload lifecycle is owned by the caller. Never restart v5, v6, or controllers,
  // including on failure or interruption; database changes may require restoration.
  return { exitCode: 0, result: { status: "prepared", code: "upgrade_prepared", restartRequired: true } };
}

if (isMain(import.meta.url)) {
  const { exitCode, result } = await prepare(process.argv.slice(2), process.env);
  if (result) console.log(JSON.stringify(result));
  process.exitCode = exitCode;
}
