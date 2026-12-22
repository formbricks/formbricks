import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type CacheKey, ErrorCode } from "@formbricks/cache";
import { acquireLock } from "./lock";

const mocks = vi.hoisted(() => ({
  tryLock: vi.fn(),
  runRedisOperation: vi.fn(),
  redisEval: vi.fn<(script: string, options: { keys: string[]; arguments: string[] }) => Promise<unknown>>(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./index", () => ({
  cache: { tryLock: mocks.tryLock, runRedisOperation: mocks.runRedisOperation },
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: mocks.warn, error: mocks.error } }));

const KEY = "fb:test:lock" as CacheKey;
const LABEL = { name: "test lock", context: { userId: "user_1" } };
const REFUSE = { whenUnavailable: "refuse" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tryLock.mockResolvedValue({ ok: true, data: true });
  mocks.redisEval.mockResolvedValue(1);
  mocks.runRedisOperation.mockImplementation((operation: (redis: unknown) => unknown) =>
    Promise.try(() => operation({ eval: mocks.redisEval }))
  );
});

afterEach(() => {
  vi.useRealTimers();
});

// That the script deletes only under the holder's token is checked against Valkey, in
// `lock.integration.test.ts`; here, only what it is given.
const releasedWith = (token: unknown) =>
  expect(mocks.redisEval).toHaveBeenCalledWith(expect.any(String), { keys: [KEY], arguments: [token] });

describe("acquireLock", () => {
  test("takes the lock with a fresh token each time and gives it back only under that acquisition's token", async () => {
    const first = await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000 }, LABEL);
    if (first.status !== "acquired") throw new Error("expected the lock");
    const firstToken = mocks.tryLock.mock.calls[0][1];
    expect(mocks.tryLock).toHaveBeenCalledWith(KEY, firstToken, 60_000);
    expect(mocks.redisEval).not.toHaveBeenCalled();
    await first.release();
    expect(mocks.redisEval).toHaveBeenLastCalledWith(expect.any(String), {
      keys: [KEY],
      arguments: [firstToken],
    });

    const second = await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000 }, LABEL);
    if (second.status !== "acquired") throw new Error("expected the lock");
    const secondToken = mocks.tryLock.mock.calls[1][1];
    expect(secondToken).not.toEqual(firstToken);
    await second.release();

    expect(mocks.redisEval).toHaveBeenLastCalledWith(expect.any(String), {
      keys: [KEY],
      arguments: [secondToken],
    });
  });

  test("retries while the lock is held, and answers busy once the wait is over", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await pending).toEqual({ status: "busy" });
    expect(mocks.tryLock.mock.calls.length).toBeGreaterThan(2);
  });

  test("makes its last attempt at the deadline, and none past it", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_100 }, LABEL);
    // Tried at 0, 250, 500, 750, 1,000 and, at the deadline, 1,100 ms: not a millisecond before it.
    await vi.advanceTimersByTimeAsync(1_099);
    expect(mocks.tryLock.mock.calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({ status: "busy" });
    expect(mocks.tryLock.mock.calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.tryLock.mock.calls).toHaveLength(6);
  });

  test("takes the lock its holder gives back just before the wait ends", async () => {
    vi.useFakeTimers();
    // The holder lets go at 990 ms of the 1,000 ms wait.
    mocks.tryLock.mockImplementation(() => Promise.resolve({ ok: true, data: performance.now() >= 990 }));

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(1_000);

    expect((await pending).status).toBe("acquired");
  });

  // Billing's webhook sync goes on without the lock when busy: it must not do so beside a key freed by then.
  test.each([
    ["takes the lock freed by then", true, "acquired"],
    ["answers busy when it is still held", false, "busy"],
  ])(
    "makes one last attempt when the retry timer fires after the wait is over, and %s",
    async (_, freeAtWake, status) => {
      let now = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      mocks.tryLock.mockImplementation(() => Promise.resolve({ ok: true, data: freeAtWake && now >= 1_100 }));
      try {
        const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL);
        await vi.advanceTimersByTimeAsync(0);
        // The event loop stalls: the 250 ms retry timer fires at 1,100 ms.
        now = 1_100;
        await vi.advanceTimersByTimeAsync(250);

        expect((await pending).status).toBe(status);
        expect(mocks.tryLock).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(mocks.tryLock).toHaveBeenCalledTimes(2);
      } finally {
        clock.mockRestore();
      }
    }
  );

  test("without a wait, tries once", async () => {
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    expect(await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000 }, LABEL)).toEqual({ status: "busy" });
    expect(mocks.tryLock).toHaveBeenCalledOnce();
  });

  test("with a wait shorter than one retry interval, still retries once, at its end", async () => {
    vi.useFakeTimers();
    mocks.tryLock
      .mockResolvedValueOnce({ ok: true, data: false })
      .mockResolvedValue({ ok: true, data: true });

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 100 }, LABEL);
    await vi.advanceTimersByTimeAsync(100);

    expect((await pending).status).toBe("acquired");
    expect(mocks.tryLock).toHaveBeenCalledTimes(2);
  });

  test("measures the wait on the monotonic clock, not the wall clock", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    // The wall clock jumps back a minute; the wait still ends after one second.
    vi.setSystemTime(Date.now() - 60_000);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await pending).toEqual({ status: "busy" });
  });

  test("takes the lock once the holder gives it back within the wait", async () => {
    vi.useFakeTimers();
    mocks.tryLock
      .mockResolvedValueOnce({ ok: true, data: false })
      .mockResolvedValue({ ok: true, data: true });

    const pending = acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(250);

    expect((await pending).status).toBe("acquired");
  });

  test("answers unavailable when the SET fails, and frees a SET Redis may have applied after the deadline", async () => {
    mocks.tryLock.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisOperationError } });

    expect(await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL)).toEqual({
      status: "unavailable",
    });
    expect(mocks.tryLock).toHaveBeenCalledOnce();
    releasedWith(mocks.tryLock.mock.calls[0][1]);
  });

  test("a caller that runs unlocked keeps a SET Redis may have applied after the deadline, so the next holder waits", async () => {
    mocks.tryLock.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisOperationError } });

    expect(
      await acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000, whenUnavailable: "runUnlocked" }, LABEL)
    ).toEqual({ status: "unavailable" });
    expect(mocks.redisEval).not.toHaveBeenCalled();
  });

  test("answers unavailable without a release when there was no connection to send the SET on", async () => {
    mocks.tryLock.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

    expect(await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000, waitMs: 1_000 }, LABEL)).toEqual({
      status: "unavailable",
    });
    expect(mocks.redisEval).not.toHaveBeenCalled();
  });

  test("a failed release never throws; it is logged with the label, and the TTL frees the lock", async () => {
    mocks.redisEval.mockRejectedValue(new Error("connection reset"));
    const lock = await acquireLock(KEY, { ...REFUSE, ttlMs: 60_000 }, LABEL);
    if (lock.status !== "acquired") throw new Error("expected the lock");

    await expect(lock.release()).resolves.toBeUndefined();

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", errName: "Error" }),
      "Could not release the test lock"
    );
    // The error's message can carry what Redis echoed back; only its name and stack are logged.
    expect(JSON.stringify(mocks.warn.mock.calls[0][0])).not.toContain("connection reset");
  });
});

describe("acquireLock with keepAlive", () => {
  const TTL_MS = 60_000;
  const KEEP_ALIVE = { ...REFUSE, ttlMs: TTL_MS, keepAlive: { maxHoldMs: 150_000 } };
  // Taking the lock goes through `tryLock`, so every script a held lock runs before its release is a renewal.
  const renewals = () => mocks.redisEval.mock.calls;

  const held = async (options: Parameters<typeof acquireLock>[1] = KEEP_ALIVE) => {
    const lock = await acquireLock(KEY, options, LABEL);
    if (lock.status !== "acquired") throw new Error("expected the lock");
    return { lock, token: mocks.tryLock.mock.calls[0][1] };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  test("renews the lease under its own token every third of the TTL while held", async () => {
    const { lock, token } = await held();

    await vi.advanceTimersByTimeAsync(TTL_MS / 3 - 1);
    expect(renewals()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(renewals()).toEqual([[expect.any(String), { keys: [KEY], arguments: [token, String(TTL_MS)] }]]);
    await vi.advanceTimersByTimeAsync(TTL_MS / 3);
    expect(renewals()).toHaveLength(2);

    await lock.release();
  });

  test("stops renewing once released", async () => {
    const { lock, token } = await held();
    await vi.advanceTimersByTimeAsync(TTL_MS / 3);
    expect(renewals()).toHaveLength(1);

    await lock.release();
    await vi.advanceTimersByTimeAsync(TTL_MS * 5);

    // One renewal, then the release; nothing after it.
    expect(mocks.redisEval).toHaveBeenCalledTimes(2);
    expect(mocks.redisEval).toHaveBeenLastCalledWith(expect.any(String), { keys: [KEY], arguments: [token] });
  });

  test("without keepAlive, never renews", async () => {
    const { lock } = await held({ ...REFUSE, ttlMs: TTL_MS });
    await vi.advanceTimersByTimeAsync(TTL_MS * 5);

    expect(renewals()).toHaveLength(0);
    await lock.release();
  });

  test("logs a lost lease by the label's ids and stops renewing it", async () => {
    const { lock } = await held();
    mocks.redisEval.mockResolvedValue(0);

    await vi.advanceTimersByTimeAsync(TTL_MS);

    expect(renewals()).toHaveLength(1);
    expect(mocks.error).toHaveBeenCalledWith(
      { userId: "user_1" },
      "Lost the test lock while its holder still ran"
    );
    await lock.release();
  });

  test("keeps renewing after a renewal Redis didn't answer, and logs it without its message", async () => {
    const { lock } = await held();
    mocks.redisEval.mockRejectedValueOnce(new Error("socket timeout"));

    await vi.advanceTimersByTimeAsync((TTL_MS / 3) * 2);

    expect(renewals()).toHaveLength(2);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", errName: "Error" }),
      "Could not renew the test lock"
    );
    expect(JSON.stringify(mocks.warn.mock.calls[0][0])).not.toContain("socket timeout");
    expect(mocks.error).not.toHaveBeenCalled();
    await lock.release();
  });

  test("ends the lease at the maximum hold: the last renewal runs only to it, and none follows", async () => {
    const { lock, token } = await held();

    await vi.advanceTimersByTimeAsync(300_000);

    // Renewed at 20, 40, 60 and 80 s for a full TTL, then at 100 s for the 50 s left of the 150 s maximum.
    expect(renewals().map(([, { arguments: args }]) => args)).toEqual([
      [token, "60000"],
      [token, "60000"],
      [token, "60000"],
      [token, "60000"],
      [token, "50000"],
    ]);
    expect(mocks.warn).toHaveBeenCalledWith(
      { userId: "user_1" },
      "Stopped renewing the test lock: held for its maximum"
    );
    await lock.release();
  });

  // Stopping after a failed last renewal would end the lease a TTL after the one before it, short of the
  // maximum hold, while the holder still runs.
  test("retries a last renewal Redis didn't answer, each time only to the maximum hold", async () => {
    const { lock, token } = await held();
    mocks.redisEval
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error("socket timeout"));

    await vi.advanceTimersByTimeAsync(300_000);

    // The last renewal at 100 s fails; the retry at 120 s ends the lease at 150 s, and none follows.
    expect(renewals().map(([, { arguments: args }]) => args)).toEqual([
      [token, "60000"],
      [token, "60000"],
      [token, "60000"],
      [token, "60000"],
      [token, "50000"],
      [token, "30000"],
    ]);
    expect(mocks.error).not.toHaveBeenCalled();
    await lock.release();
  });

  test("stops retrying a failing renewal once the maximum hold has passed", async () => {
    const { lock } = await held();
    await vi.advanceTimersByTimeAsync(80_000);
    mocks.redisEval.mockRejectedValue(new Error("socket timeout"));

    await vi.advanceTimersByTimeAsync(300_000);

    // Tried at 100, 120 and 140 s; at 160 s the 150 s maximum is over.
    expect(renewals()).toHaveLength(7);
    expect(mocks.warn).toHaveBeenLastCalledWith(
      { userId: "user_1" },
      "Stopped renewing the test lock: held for its maximum"
    );
    mocks.redisEval.mockResolvedValue(1);
    await lock.release();
  });
});
