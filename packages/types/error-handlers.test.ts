import { describe, expect, test } from "vitest";
import { errorName, sdkErrorCode } from "./error-handlers";

describe("SDK log diagnostics", () => {
  test("keeps the error kind without the message or cause", () => {
    const failure = Object.assign(new TypeError("private input"), { cause: new Error("private cause") });

    expect(errorName(failure)).toBe("TypeError");
  });

  test("uses the value type for a thrown string or an object impersonating an Error", () => {
    expect(errorName("private input")).toBe("string");
    expect(errorName({ name: "private input" })).toBe("object");
  });

  test("falls back to the type when an error has no usable name", () => {
    expect(errorName(Object.assign(new Error("private input"), { name: "" }))).toBe("object");
  });

  test("accepts only string codes from structured SDK failures", () => {
    expect(sdkErrorCode({ code: "forbidden", message: "private input" })).toBe("forbidden");
    expect(sdkErrorCode({ code: 403 })).toBeUndefined();
    expect(sdkErrorCode(null)).toBeUndefined();
  });

  test("a revoked host proxy cannot interrupt error reporting", () => {
    const { proxy, revoke } = Proxy.revocable(new Error("private input"), {});
    revoke();

    expect(errorName(proxy)).toBe("object");
    expect(sdkErrorCode(proxy)).toBeUndefined();
  });
});
