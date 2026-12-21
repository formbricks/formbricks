#!/usr/local/bin/node
import { pathToFileURL } from "node:url";
import { imageRoot, runStep, signalExitCode } from "./run-step.mjs";

// The image's CMD and its `formbricks-migrate` command. They were a shell script until the image lost
// its shell (ENG-7336); the steps, their order and their limits are the same.

const MIGRATION_TIMEOUT_SECONDS = 300;
const SAML_SETUP_TIMEOUT_SECONDS = 60;

const createSteps = (root, env, runner, mode) => {
  const run = async (script, args, options) => {
    const result = await runner(process.execPath, [`${root}${script}`, ...args], {
      ...options,
      env,
      cwd: root,
    });
    // A `docker stop` during a step ends the start: nothing after it may run.
    if (result.interruptedBy) process.exit(signalExitCode(result.interruptedBy));
    return result;
  };

  return {
    /** Stops with the validator's own exit status, before any database work. */
    async validateEnvironment() {
      console.log("Validating environment variables...");
      const { exitCode } = await run("validate-env.mjs", mode === "server" ? ["--server"] : []);
      if (exitCode !== 0) process.exit(exitCode);
    },
    /** A hung connection fails the step at its limit instead of blocking the start. */
    async databaseStep(name, timeoutSeconds, script) {
      console.log(`Using timeout (${timeoutSeconds} seconds) for ${name}`);
      const { exitCode } = await run(script, [], { timeoutSeconds });
      if (exitCode !== 0) {
        console.log(`❌ ${name} failed or timed out after ${timeoutSeconds} seconds`);
        console.log("📋 This might indicate database connectivity issues");
        // Startup reports any setup failure as 1. Compose forwards the migration status, including 124 on timeout.
        process.exit(mode === "server" ? 1 : exitCode);
      }
    },
  };
};

const applyMigrations = (steps) =>
  steps.databaseStep(
    "database migration",
    MIGRATION_TIMEOUT_SECONDS,
    "packages/database/dist/scripts/apply-migrations.js"
  );

/**
 * The container's CMD: validate, migrate unless a migration job does, set up SAML, serve. `run` is the
 * step runner, a parameter so the tests can read each step's limit without waiting for it.
 */
export async function start({ root = imageRoot, env = process.env, run = runStep } = {}) {
  env.NODE_ENV = "production";
  const steps = createSteps(root, env, run, "server");

  await steps.validateEnvironment();

  if (env.SKIP_STARTUP_MIGRATION === "true") {
    console.log("⏭️ Skipping startup migrations (handled by migration job)");
  } else {
    console.log("🗃️ Running database migrations...");
    await applyMigrations(steps);
  }

  console.log("🗃️ Running SAML database setup...");
  await steps.databaseStep(
    "SAML database setup",
    SAML_SETUP_TIMEOUT_SECONDS,
    "packages/database/dist/scripts/create-saml-database.js"
  );

  console.log("✅ Database setup completed");
  console.log("🚀 Starting Next.js server...");
  // Loaded into this process, as `exec` did: the server stays PID 1 and owns the signal handling.
  await import(pathToFileURL(`${root}apps/web/online-server.js`).href);
}

/** `formbricks-migrate`: what a migration container runs. Validates without the server-only checks. */
export async function migrate({ root = imageRoot, env = process.env, run = runStep } = {}) {
  env.NODE_ENV = "production";
  const steps = createSteps(root, env, run, "migrate");

  await steps.validateEnvironment();
  await applyMigrations(steps);
}

if (import.meta.main) await start();
