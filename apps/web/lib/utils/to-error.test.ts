import { describe, expect, test } from "vitest";
import { toError } from "./to-error";

describe("toError", () => {
  test("passes an Error through unchanged", () => {
    const error = new TypeError("boom");

    expect(toError(error)).toBe(error);
  });

  test("passes an AbortSignal's default reason through unchanged, so callers still see its name", () => {
    const controller = new AbortController();
    controller.abort();

    const reason: unknown = controller.signal.reason;
    expect(toError(reason)).toBe(reason);
    expect(toError(reason).name).toBe("AbortError");
  });

  test("passes a timeout signal's reason through unchanged", async () => {
    const signal = AbortSignal.timeout(1);
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));

    expect(toError(signal.reason).name).toBe("TimeoutError");
  });

  test.each([["a string"], [42], [{ code: "E" }], [undefined], [null]])(
    "wraps %j in an Error that keeps it as the cause",
    (value) => {
      const error = toError(value);

      expect(error).toBeInstanceOf(Error);
      expect(error.cause).toBe(value);
    }
  );
});
