#!/usr/local/bin/node
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, runStep, signalExitCode } from "./run-step.mjs";

// The image's CMD and its `formbricks-migrate` command. They were a shell script until the image lost
// its shell (ENG-7336); the steps, their order and their limits are the same.

const MIGRATION_TIMEOUT_SECONDS = 300;
const SAML_SETUP_TIMEOUT_SECONDS = 60;

/** The image's /home/nextjs: these scripts live in its `bin` directory. */
const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const createSteps = (root, env) => {
  const run = async (script, args, options) => {
    const result = await runStep(process.execPath, [`${root}${script}`, ...args], {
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
    async validateEnvironment(...args) {
      console.log("Validating environment variables...");
      const { exitCode } = await run("validate-env.mjs", args);
      if (exitCode !== 0) process.exit(exitCode);
    },
    /** A hung connection fails the step at its limit instead of blocking the start. */
    async databaseStep(name, timeoutSeconds, script) {
      console.log(`Using timeout (${timeoutSeconds} seconds) for ${name}`);
      const { exitCode } = await run(script, [], { timeoutSeconds });
      if (exitCode !== 0) {
        console.log(`❌ ${name} failed or timed out after ${timeoutSeconds} seconds`);
        console.log("📋 This might indicate database connectivity issues");
        process.exit(1);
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

/** The container's CMD: validate, migrate unless a migration job does, set up SAML, serve. */
export async function start({ root = defaultRoot, env = process.env } = {}) {
  env.NODE_ENV = "production";
  const steps = createSteps(root, env);

  await steps.validateEnvironment("--server");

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
export async function migrate({ root = defaultRoot, env = process.env } = {}) {
  env.NODE_ENV = "production";
  const steps = createSteps(root, env);

  await steps.validateEnvironment();
  await applyMigrations(steps);
}

if (isMain(import.meta.url)) await start();
