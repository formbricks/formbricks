import { describe, expect, test } from "vitest";
import { initialize } from "../../apps/web/scripts/docker/formbricks-authzed-initialize.mjs";

// The chart's install hook retried `formbricks-authzed upgrade prepare` in a shell loop. The image has no
// shell (ENG-7336), so the loop is this command.

const ended = (exitCode: number, interruptedBy?: string) => ({
  exitCode,
  timedOut: false,
  interruptedBy,
  output: "",
});

const execute = async (results: ReturnType<typeof ended>[]) => {
  const calls: string[] = [];
  const waits: number[] = [];
  const written: string[] = [];
  const exitCode = await initialize({
    root: "/home/nextjs/",
    run: async (command: string, args: string[], options: { cwd: string }) => {
      expect(command).toBe(process.execPath);
      expect(args[0]).toBe("/home/nextjs/authzed-cli/index.mjs");
      expect(options).toEqual({ cwd: "/home/nextjs/" });
      calls.push(args.slice(1).join(" "));
      return results[calls.length - 1] ?? results.at(-1)!;
    },
    wait: async (milliseconds: number) => {
      waits.push(milliseconds);
    },
    write: (line: string) => written.push(line),
  });
  return { exitCode, calls, waits, written };
};

describe("formbricks-authzed-initialize", () => {
  test("prepares, then checks", async () => {
    const result = await execute([ended(0), ended(0)]);

    expect(result).toEqual({
      exitCode: 0,
      calls: ["upgrade prepare", "upgrade check"],
      waits: [],
      written: [],
    });
  });

  test("retries the preparation every five seconds until SpiceDB answers", async () => {
    const result = await execute([ended(1), ended(1), ended(0), ended(0)]);

    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual(["upgrade prepare", "upgrade prepare", "upgrade prepare", "upgrade check"]);
    expect(result.waits).toEqual([5000, 5000]);
  });

  test("gives up after 120 attempts, without checking", async () => {
    const result = await execute([ended(1)]);

    expect(result.exitCode).toBe(1);
    expect(result.calls).toEqual(Array(120).fill("upgrade prepare"));
    expect(result.waits).toHaveLength(119);
    expect(result.written).toEqual(['{"code":"authzed_unavailable","retryable":true,"status":"failed"}']);
  });

  test("fails with the check's own status", async () => {
    const result = await execute([ended(0), ended(2)]);

    expect(result.exitCode).toBe(2);
    expect(result.waits).toEqual([]);
  });

  test("stops retrying when the container is stopped", async () => {
    const result = await execute([ended(1), ended(143, "SIGTERM")]);

    expect(result.exitCode).toBe(143);
    expect(result.calls).toEqual(["upgrade prepare", "upgrade prepare"]);
  });
});
