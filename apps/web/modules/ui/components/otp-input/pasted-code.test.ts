import { describe, expect, test } from "vitest";
import { getPastedCode } from "./pasted-code";

describe("getPastedCode", () => {
  test.each([
    ["123456", "123456"],
    ["123 456", "123456"],
    ["123-456", "123456"],
    [" 123456\n", "123456"],
    ["Your code: 12 34 56.", "123456"],
  ])("reads %j as the code %j", (text, code) => {
    expect(getPastedCode(text, 6)).toBe(code);
  });

  test.each(["12345", "1234567", "123 4567", ""])("finds no six-digit code in %j", (text) => {
    expect(getPastedCode(text, 6)).toBeNull();
  });

  test.each(["abcdef", "hello world", "------"])("finds no code in text without digits: %j", (text) => {
    expect(getPastedCode(text, 6)).toBeNull();
  });

  test("measures the code against the input's own length", () => {
    expect(getPastedCode("12-34", 4)).toBe("1234");
    expect(getPastedCode("12-34", 6)).toBeNull();
  });
});
