// What the AuthZed install hook runs, as `node -e`: the app image has no shell from 6.4 (ENG-7336), and
// Node is in every release's image. On a fresh install SpiceDB may still be starting, so the first
// preparation is retried until it succeeds, then checked. An upgrade never runs this: preparing an
// existing installation is an explicit maintenance operation.
const { spawn } = require("node:child_process");

const AUTHZED_CLI = "/home/nextjs/authzed-cli/index.mjs";
const MAX_ATTEMPTS = 120;
const RETRY_DELAY_MS = 5000;

/**
 * Runs one operator command with its output passed through, and resolves with its exit code and the JSON
 * result it printed last, if any.
 */
const runAuthzed = (args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [AUTHZED_CLI, ...args], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      output += chunk;
    });
    child.once("error", () => resolve({ exitCode: 127 }));
    child.once("close", (code) => {
      let result;
      try {
        result = JSON.parse(
          output
            .trim()
            .split("\n")
            .findLast((line) => line.startsWith("{")) ?? "null"
        );
      } catch {
        // Without a CLI result there is no evidence of a transient SpiceDB failure.
      }
      resolve({ exitCode: code ?? 1, result: result ?? undefined });
    });
  });

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Whether waiting can help. The command says so itself: a failed command carries `retryable`, and one
 * blocked by an unhealthy SpiceDB carries it on its health check. A wrong token or a disabled AuthZed is
 * not going to change. This release cannot deliver unknown outbox types or replay dead letters either.
 * The hook then fails at once with the command's own result as its last line.
 */
const isPermanent = (result) =>
  !result ||
  result.retryable === false ||
  result.health?.retryable === false ||
  result.outbox?.deadLettered > 0 ||
  result.outbox?.unknownType > 0;

/**
 * Returns the exit code. Each command prints its own JSON result; when every attempt failed, one more
 * line says so in the same form. The parameters let the tests do without the image and the ten minutes.
 */
async function initialize({ run = runAuthzed, wait = sleep, write = console.log } = {}) {
  for (let attempt = 1; ; attempt++) {
    const prepared = await run(["upgrade", "prepare"]);
    if (prepared.exitCode === 0) break;
    if (isPermanent(prepared.result)) return prepared.exitCode;
    if (attempt >= MAX_ATTEMPTS) {
      write(JSON.stringify({ code: "authzed_unavailable", retryable: true, status: "failed" }));
      return 1;
    }
    await wait(RETRY_DELAY_MS);
  }
  return (await run(["upgrade", "check"])).exitCode;
}

if (module.id === "[eval]") {
  // As PID 1, Node ignores a stop signal it has no handler for; the hook's pod would wait out its grace period.
  process.on("SIGTERM", () => process.exit(143));
  initialize().then((exitCode) => process.exit(exitCode));
} else {
  module.exports = { initialize };
}
