import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";

// The chart's install hook retried `formbricks-authzed upgrade prepare` in a shell loop. The 6.3 image has no
// shell (ENG-7336), so the loop is a script the chart runs with Node.
const { initialize } = createRequire(import.meta.url)(
  "../../charts/formbricks/files/authzed-initialize.cjs"
) as {
  initialize: (options: {
    run: (args: string[]) => Promise<number>;
    wait: (milliseconds: number) => Promise<void>;
    write: (line: string) => void;
  }) => Promise<number>;
};

const execute = async (exitCodes: number[]) => {
  const calls: string[] = [];
  const waits: number[] = [];
  const written: string[] = [];
  const exitCode = await initialize({
    run: async (args) => {
      calls.push(args.join(" "));
      return exitCodes[calls.length - 1] ?? exitCodes.at(-1)!;
    },
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
    write: (line) => written.push(line),
  });
  return { exitCode, calls, waits, written };
};

describe("the AuthZed install hook", () => {
  test("prepares, then checks", async () => {
    const result = await execute([0, 0]);

    expect(result).toEqual({
      exitCode: 0,
      calls: ["upgrade prepare", "upgrade check"],
      waits: [],
      written: [],
    });
  });

  test("retries the preparation every five seconds until SpiceDB answers", async () => {
    const result = await execute([1, 1, 0, 0]);

    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual(["upgrade prepare", "upgrade prepare", "upgrade prepare", "upgrade check"]);
    expect(result.waits).toEqual([5000, 5000]);
  });

  test("gives up after 120 attempts, without checking", async () => {
    const result = await execute([1]);

    expect(result.exitCode).toBe(1);
    expect(result.calls).toEqual(Array(120).fill("upgrade prepare"));
    expect(result.waits).toHaveLength(119);
    expect(result.written).toEqual(['{"code":"authzed_unavailable","retryable":true,"status":"failed"}']);
  });

  test("fails with the check's own status", async () => {
    const result = await execute([0, 2]);

    expect(result.exitCode).toBe(2);
    expect(result.waits).toEqual([]);
  });
});
