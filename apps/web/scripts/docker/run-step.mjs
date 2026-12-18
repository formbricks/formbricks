import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The image has no shell, so the container's entry points are Node scripts and this stands in for
// coreutils' `timeout`: it runs one child process, bounds it, and reports how it ended.

/** After the limit a step gets SIGTERM; one that ignores it is killed this much later. */
const KILL_GRACE_MS = 10_000;
const FORWARDED_SIGNALS = ["SIGTERM", "SIGINT"];

/**
 * Runs `command` to completion and resolves with how it ended. Never rejects.
 *
 * - `timeoutSeconds`: the step's limit; without one it runs unbounded.
 * - `capture`: "stdout" or "both" returns that output instead of printing it; the rest is discarded.
 * - A SIGTERM or SIGINT sent to this process while the step runs is passed on to it, and reported as
 *   `interruptedBy`: as PID 1, Node would otherwise ignore the signal and `docker stop` would wait out
 *   its grace period.
 *
 * `exitCode` is 124 for a timeout, as `timeout` reports it, and 127 when the command could not start.
 */
export function runStep(
  command,
  args,
  { timeoutSeconds, capture, env = process.env, cwd, killGraceMs = KILL_GRACE_MS } = {}
) {
  return new Promise((resolve) => {
    const stdio = ["ignore", capture ? "pipe" : "inherit", capture === "both" ? "pipe" : "inherit"];
    if (capture === "stdout") stdio[2] = "ignore";
    const child = spawn(command, args, { stdio, env, cwd });
    const chunks = [];
    child.stdout?.on("data", (chunk) => chunks.push(chunk));
    child.stderr?.on("data", (chunk) => chunks.push(chunk));

    let timedOut = false;
    let interruptedBy;
    let killTimer;
    const stop = (signal) => {
      child.kill(signal);
      killTimer ??= setTimeout(() => child.kill("SIGKILL"), killGraceMs);
    };
    const limitTimer =
      timeoutSeconds === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            stop("SIGTERM");
          }, timeoutSeconds * 1000);
    const forward = Object.fromEntries(
      FORWARDED_SIGNALS.map((signal) => [
        signal,
        () => {
          interruptedBy ??= signal;
          stop(signal);
        },
      ])
    );
    for (const signal of FORWARDED_SIGNALS) process.on(signal, forward[signal]);

    const finish = (exitCode) => {
      clearTimeout(limitTimer);
      clearTimeout(killTimer);
      for (const signal of FORWARDED_SIGNALS) process.off(signal, forward[signal]);
      resolve({
        exitCode: timedOut ? 124 : exitCode,
        timedOut,
        interruptedBy,
        output: Buffer.concat(chunks).toString("utf8"),
      });
    };
    child.once("error", () => finish(127));
    // `close` rather than `exit`: the captured output is complete only once the pipes have closed.
    child.once("close", (code, signal) => finish(code ?? (signal ? 128 : 1)));
  });
}

/** The exit status a shell would report for a process ended by `signal`. */
export const signalExitCode = (signal) => (signal === "SIGINT" ? 130 : 143);

/**
 * Whether the module at `moduleUrl` is the script Node was started with. The image starts the entry
 * points through symlinks in /usr/local/bin, so both sides are compared as real paths.
 */
export function isMain(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
  } catch (error) {
    // Node was started with something that is not a file (`node -e`, say), so no script is the main one.
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

/** The image's /home/nextjs: the entry points live in its `bin` directory, beside what they start. */
export const imageRoot = fileURLToPath(new URL("../", import.meta.url));
