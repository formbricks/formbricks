// What the AuthZed install hook runs, as `node -e`: the app image has no shell from 6.3 (ENG-7336), and
// Node is in every release's image. On a fresh install SpiceDB may still be starting, so the first
// preparation is retried until it succeeds, then checked. An upgrade never runs this: preparing an
// existing installation is an explicit maintenance operation.
const { spawn } = require("node:child_process");

const AUTHZED_CLI = "/home/nextjs/authzed-cli/index.mjs";
const MAX_ATTEMPTS = 120;
const RETRY_DELAY_MS = 5000;

/** Runs one operator command with its output passed through, and resolves with its exit code. */
const runAuthzed = (args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [AUTHZED_CLI, ...args], { stdio: "inherit" });
    child.once("error", () => resolve(127));
    child.once("close", (code) => resolve(code ?? 1));
  });

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Returns the exit code. Each command prints its own JSON result; when every attempt failed, one more
 * line says so in the same form. The parameters let the tests do without the image and the ten minutes.
 */
async function initialize({ run = runAuthzed, wait = sleep, write = console.log } = {}) {
  for (let attempt = 1; (await run(["upgrade", "prepare"])) !== 0; attempt++) {
    if (attempt >= MAX_ATTEMPTS) {
      write(JSON.stringify({ code: "authzed_unavailable", retryable: true, status: "failed" }));
      return 1;
    }
    await wait(RETRY_DELAY_MS);
  }
  return run(["upgrade", "check"]);
}

if (module.id === "[eval]") {
  // As PID 1, Node ignores a stop signal it has no handler for; the hook's pod would wait out its grace period.
  process.on("SIGTERM", () => process.exit(143));
  initialize().then((exitCode) => process.exit(exitCode));
} else {
  module.exports = { initialize };
}
