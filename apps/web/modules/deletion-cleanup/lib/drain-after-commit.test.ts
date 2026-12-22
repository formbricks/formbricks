import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { drainDeletionCleanups } from "./drain";
import { POST_COMMIT_DRAIN_WAIT_MS, drainAfterCommit } from "./drain-after-commit";

vi.mock("server-only", () => ({}));
vi.mock("./drain", () => ({ drainDeletionCleanups: vi.fn() }));

describe("drainAfterCommit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("drains exactly the given rows and returns once the drain does", async () => {
    vi.mocked(drainDeletionCleanups).mockResolvedValue({ done: 2, again: 0, failed: 0 });
    const onError = vi.fn();

    await drainAfterCommit(["cln-1", "cln-2"], onError);

    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cln-1", "cln-2"] });
    expect(onError).not.toHaveBeenCalled();
  });

  test("hands a failed drain to onError instead of throwing", async () => {
    const error = new Error("storage down");
    vi.mocked(drainDeletionCleanups).mockRejectedValue(error);
    const onError = vi.fn();

    await expect(drainAfterCommit(["cln-1"], onError)).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(error);
  });

  test("stops waiting for a stalled drain once the wait runs out", async () => {
    // Storage accepted the connection and never answers.
    vi.mocked(drainDeletionCleanups).mockReturnValue(new Promise(() => {}));
    let settled = false;
    const waiting = drainAfterCommit(["cln-1"], vi.fn()).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(POST_COMMIT_DRAIN_WAIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(settled).toBe(true);
  });
});
