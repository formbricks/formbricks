import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type CacheKey, ErrorCode } from "@formbricks/cache";
import { acquireLock } from "./lock";

const mocks = vi.hoisted(() => ({
  tryLock: vi.fn(),
  runRedisOperation: vi.fn(),
  redisEval: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./index", () => ({
  cache: { tryLock: mocks.tryLock, runRedisOperation: mocks.runRedisOperation },
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: mocks.warn } }));

const KEY = "fb:test:lock" as CacheKey;
const LABEL = { name: "test lock", context: { userId: "user_1" } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tryLock.mockResolvedValue({ ok: true, data: true });
  mocks.redisEval.mockResolvedValue(1);
  mocks.runRedisOperation.mockImplementation(async (operation: (redis: unknown) => unknown) =>
    operation({ eval: mocks.redisEval })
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
  test("takes the lock with a token of its own and gives it back only under that token", async () => {
    const lock = await acquireLock(KEY, { ttlMs: 60_000 }, LABEL);
    if (lock.status !== "acquired") throw new Error("expected the lock");
    const token = mocks.tryLock.mock.calls[0][1];
    expect(mocks.tryLock).toHaveBeenCalledWith(KEY, token, 60_000);
    expect(mocks.redisEval).not.toHaveBeenCalled();

    await lock.release();

    releasedWith(token);
  });

  test("retries while the lock is held, and answers busy once the wait is over", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await pending).toEqual({ status: "busy" });
    expect(mocks.tryLock.mock.calls.length).toBeGreaterThan(2);
  });

  test("makes its last attempt just inside the wait, and none past it", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(975);

    // Tried at 0, 250, 500, 750 and 975 ms.
    expect(await pending).toEqual({ status: "busy" });
    expect(mocks.tryLock).toHaveBeenCalledTimes(5);
  });

  test("starts no attempt when the retry timer fires after the wait is over", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });
    try {
      const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL);
      await vi.advanceTimersByTimeAsync(0);
      // The event loop stalls: the 250 ms retry timer fires at 1,100 ms.
      now = 1_100;
      await vi.advanceTimersByTimeAsync(250);

      expect(await pending).toEqual({ status: "busy" });
      expect(mocks.tryLock).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  test("without a wait, tries once", async () => {
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    expect(await acquireLock(KEY, { ttlMs: 60_000 }, LABEL)).toEqual({ status: "busy" });
    expect(mocks.tryLock).toHaveBeenCalledOnce();
  });

  test("with a wait no longer than one retry, still retries once before it ends", async () => {
    vi.useFakeTimers();
    mocks.tryLock
      .mockResolvedValueOnce({ ok: true, data: false })
      .mockResolvedValue({ ok: true, data: true });

    const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 250 }, LABEL);
    await vi.advanceTimersByTimeAsync(225);

    expect((await pending).status).toBe("acquired");
    expect(mocks.tryLock).toHaveBeenCalledTimes(2);
  });

  test("measures the wait on the monotonic clock, not the wall clock", async () => {
    vi.useFakeTimers();
    mocks.tryLock.mockResolvedValue({ ok: true, data: false });

    const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL);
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

    const pending = acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL);
    await vi.advanceTimersByTimeAsync(250);

    expect((await pending).status).toBe("acquired");
  });

  test("answers unavailable when the SET fails, and frees a SET Redis may have applied after the deadline", async () => {
    mocks.tryLock.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisOperationError } });

    expect(await acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL)).toEqual({
      status: "unavailable",
    });
    expect(mocks.tryLock).toHaveBeenCalledOnce();
    releasedWith(mocks.tryLock.mock.calls[0][1]);
  });

  test("answers unavailable without a release when there was no connection to send the SET on", async () => {
    mocks.tryLock.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

    expect(await acquireLock(KEY, { ttlMs: 60_000, waitMs: 1_000 }, LABEL)).toEqual({
      status: "unavailable",
    });
    expect(mocks.redisEval).not.toHaveBeenCalled();
  });

  test("a failed release never throws; it is logged with the label, and the TTL frees the lock", async () => {
    mocks.redisEval.mockRejectedValue(new Error("connection reset"));
    const lock = await acquireLock(KEY, { ttlMs: 60_000 }, LABEL);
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
