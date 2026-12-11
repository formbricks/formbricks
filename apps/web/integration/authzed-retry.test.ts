import { describe, expect, test, vi } from "vitest";
import {
  OVERLOAD_RETRY_ATTEMPTS,
  OVERLOAD_RETRY_BASE_DELAY_MS,
  reconcileUntilNotOverloaded,
} from "./authzed-retry";

const outcome = (codes: string[]) => ({
  counters: { failed: codes.length } as never,
  failures: codes.map((code) => ({ attempts: 3, code, organizationId: "org", retryable: true })),
  scope: "all" as const,
});

describe("reconcileUntilNotOverloaded", () => {
  test("returns the first clean result without sleeping", async () => {
    const sleep = vi.fn();
    const apply = vi.fn().mockResolvedValue(outcome([]));

    await reconcileUntilNotOverloaded(apply, sleep);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("retries an overloaded answer with doubling backoff, then returns once it clears", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const apply = vi
      .fn()
      .mockResolvedValueOnce(outcome(["authzed_overloaded"]))
      .mockResolvedValueOnce(outcome(["authzed_overloaded"]))
      .mockResolvedValueOnce(outcome([]));

    await reconcileUntilNotOverloaded(apply, sleep);

    expect(apply).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[OVERLOAD_RETRY_BASE_DELAY_MS], [OVERLOAD_RETRY_BASE_DELAY_MS * 2]]);
  });

  test("gives up after the retry budget and names the code, scope and attempts", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const apply = vi.fn().mockResolvedValue(outcome(["authzed_overloaded", "authzed_overloaded"]));

    await expect(reconcileUntilNotOverloaded(apply, sleep)).rejects.toThrow(
      `AuthZed integration fixture reconciliation failed (scope all, 2 failed, codes: authzed_overloaded, ${OVERLOAD_RETRY_ATTEMPTS + 1} attempts)`
    );
    expect(apply).toHaveBeenCalledTimes(OVERLOAD_RETRY_ATTEMPTS + 1);
    expect(sleep).toHaveBeenCalledTimes(OVERLOAD_RETRY_ATTEMPTS);
  });

  test.each([
    ["a failed precondition", ["authzed_failed_precondition"]],
    ["an internal error", ["authzed_internal"]],
    ["an overload mixed with a real failure", ["authzed_overloaded", "authzed_failed_precondition"]],
  ])("never retries %s", async (_label, codes) => {
    const sleep = vi.fn();
    const apply = vi.fn().mockResolvedValue(outcome(codes));

    await expect(reconcileUntilNotOverloaded(apply, sleep)).rejects.toThrow(
      "AuthZed integration fixture reconciliation failed (scope all"
    );
    expect(apply).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("does not retry when the capped failure list hides failures of unknown code", async () => {
    const sleep = vi.fn();
    const apply = vi.fn().mockResolvedValue({
      ...outcome(["authzed_overloaded", "authzed_overloaded"]),
      counters: { failed: 150 } as never,
    });

    await expect(reconcileUntilNotOverloaded(apply, sleep)).rejects.toThrow("150 failed");
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("does not retry failures it was told nothing about", async () => {
    const sleep = vi.fn();
    const apply = vi.fn().mockResolvedValue({ ...outcome([]), counters: { failed: 4 } as never });

    await expect(reconcileUntilNotOverloaded(apply, sleep)).rejects.toThrow("codes: none reported");
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
