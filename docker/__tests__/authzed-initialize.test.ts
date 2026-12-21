import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";

// The chart's install hook retried `formbricks-authzed upgrade prepare` in a shell loop. The 6.4 image has no
// shell (ENG-7336), so the loop is a script the chart runs with Node.
const { initialize } = createRequire(import.meta.url)(
  "../../charts/formbricks/files/authzed-initialize.cjs"
) as {
  initialize: (options: {
    run: (args: string[]) => Promise<TOutcome>;
    wait: (milliseconds: number) => Promise<void>;
    write: (line: string) => void;
  }) => Promise<number>;
};

type TOutcome = { exitCode: number; result?: object };
// What the operator CLI prints while SpiceDB is still starting, and for a token it will never accept.
const starting = {
  exitCode: 2,
  result: {
    health: { status: "unhealthy", code: "authzed_unavailable", retryable: true },
    status: "blocked",
  },
};
const ok = { exitCode: 0, result: { status: "prepared" } };

const execute = async (outcomes: TOutcome[]) => {
  const calls: string[] = [];
  const waits: number[] = [];
  const written: string[] = [];
  const exitCode = await initialize({
    run: async (args) => {
      calls.push(args.join(" "));
      return outcomes[calls.length - 1] ?? outcomes.at(-1)!;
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
    const result = await execute([ok, ok]);

    expect(result).toEqual({
      exitCode: 0,
      calls: ["upgrade prepare", "upgrade check"],
      waits: [],
      written: [],
    });
  });

  test("retries the preparation every five seconds until SpiceDB answers", async () => {
    const result = await execute([starting, { exitCode: 1, result: { retryable: true } }, ok, ok]);

    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual(["upgrade prepare", "upgrade prepare", "upgrade prepare", "upgrade check"]);
    expect(result.waits).toEqual([5000, 5000]);
  });

  test("gives up after 120 attempts, without checking", async () => {
    const result = await execute([starting]);

    expect(result.exitCode).toBe(1);
    expect(result.calls).toEqual(Array(120).fill("upgrade prepare"));
    expect(result.waits).toHaveLength(119);
    expect(result.written).toEqual(['{"code":"authzed_unavailable","retryable":true,"status":"failed"}']);
  });

  test("fails with the check's own status", async () => {
    const result = await execute([ok, { exitCode: 2 }]);

    expect(result.exitCode).toBe(2);
    expect(result.waits).toEqual([]);
  });

  test.each([
    { name: "a CLI that fails to start", outcome: { exitCode: 127 } },
    { name: "a CLI that exits without a result", outcome: { exitCode: 1 } },
    {
      name: "a token SpiceDB rejects",
      outcome: {
        exitCode: 2,
        result: {
          health: { status: "unhealthy", code: "authzed_unauthenticated", retryable: false },
          status: "blocked",
        },
      },
    },
    {
      name: "a dead-lettered outbox event",
      outcome: {
        exitCode: 2,
        result: { outbox: { status: "drained", deadLettered: 1, failed: 0 }, status: "blocked" },
      },
    },
    {
      name: "an outbox target type this release cannot deliver",
      outcome: {
        exitCode: 2,
        result: { outbox: { pending: 0, deadLettered: 0, unknownType: 1 }, status: "blocked" },
      },
    },
    {
      name: "a configuration the command refuses",
      outcome: { exitCode: 1, result: { code: "authzed_disabled", retryable: false, status: "failed" } },
    },
  ])("fails at once, with the command's own status, on $name", async ({ outcome }) => {
    const result = await execute([outcome]);

    expect(result).toEqual({
      exitCode: outcome.exitCode,
      calls: ["upgrade prepare"],
      waits: [],
      written: [],
    });
  });
});
