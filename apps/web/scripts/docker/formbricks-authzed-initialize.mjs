#!/usr/local/bin/node
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isMain, runStep, signalExitCode } from "./run-step.mjs";

// What the chart's install hook runs: on a fresh install SpiceDB may still be starting, so the first
// preparation is retried until it succeeds, then checked. An upgrade never runs this: preparing an
// existing installation is an explicit maintenance operation (formbricks-authzed-prepare).

/** The image's /home/nextjs: this script lives in its `bin` directory. */
const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const MAX_ATTEMPTS = 120;
const RETRY_DELAY_MS = 5_000;

/**
 * Returns the exit code. Each command prints its own JSON result; when every attempt failed, one more
 * line says so in the same form. `run` and `wait` are parameters so the tests need neither the image
 * nor the ten minutes.
 */
export async function initialize({
  run = runStep,
  wait = sleep,
  root = defaultRoot,
  write = console.log,
} = {}) {
  const authzed = (...args) =>
    run(process.execPath, [`${root}authzed-cli/index.mjs`, ...args], { cwd: root });

  for (let attempt = 1; ; attempt++) {
    const prepared = await authzed("upgrade", "prepare");
    if (prepared.interruptedBy) return signalExitCode(prepared.interruptedBy);
    if (prepared.exitCode === 0) break;
    if (attempt >= MAX_ATTEMPTS) {
      write(JSON.stringify({ code: "authzed_unavailable", retryable: true, status: "failed" }));
      return 1;
    }
    await wait(RETRY_DELAY_MS);
  }

  const checked = await authzed("upgrade", "check");
  return checked.interruptedBy ? signalExitCode(checked.interruptedBy) : checked.exitCode;
}

if (isMain(import.meta.url)) process.exitCode = await initialize();
