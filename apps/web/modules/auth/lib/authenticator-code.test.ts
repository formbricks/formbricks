import { describe, expect, test } from "vitest";
import { AUTHENTICATOR_CODE_DIGITS, AUTHENTICATOR_CODE_PATTERN } from "./authenticator-code";

describe("authenticator code shape", () => {
  test.each([
    ["123456", true],
    ["12345", false],
    ["1234567", false],
    ["12345a", false],
    [" 123456", false],
  ])("%j is a whole code: %s", (code, valid) => {
    expect(AUTHENTICATOR_CODE_PATTERN.test(code)).toBe(valid);
  });

  test("is six digits", () => {
    expect(AUTHENTICATOR_CODE_DIGITS).toBe(6);
  });
});
