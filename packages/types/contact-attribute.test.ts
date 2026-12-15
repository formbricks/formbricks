import { describe, expect, test } from "vitest";
import {
  CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH,
  getContactIdentityAttributeLengthIssue,
  isContactAttributeValueTooLong,
  truncateContactAttributeValue,
} from "./contact-attribute";

// Four UTF-8 bytes and two UTF-16 code units each.
const EMOJI = "😀";

describe("contact attribute value length (ENG-1744)", () => {
  test("caps values at 500 characters", () => {
    expect(CONTACT_ATTRIBUTE_STORED_VALUE_MAX_LENGTH).toBe(500);
  });

  test.each([
    [499, false],
    [500, false],
    [501, true],
  ])("a %i-character value is too long: %s", (length, tooLong) => {
    expect(isContactAttributeValueTooLong("a".repeat(length))).toBe(tooLong);
  });

  test("counts code points, not UTF-16 code units", () => {
    // 500 emoji are 1000 code units, but 500 characters.
    expect(isContactAttributeValueTooLong(EMOJI.repeat(500))).toBe(false);
    expect(isContactAttributeValueTooLong(EMOJI.repeat(501))).toBe(true);
  });

  test("keeps a value of up to 500 characters as it is", () => {
    const value = "b".repeat(500);
    expect(truncateContactAttributeValue(value)).toBe(value);
    expect(truncateContactAttributeValue("")).toBe("");
    expect(truncateContactAttributeValue(EMOJI.repeat(500))).toBe(EMOJI.repeat(500));
  });

  test("truncates a 501-character value to its first 500 characters", () => {
    expect(truncateContactAttributeValue(`${"c".repeat(500)}d`)).toBe("c".repeat(500));
  });

  test("truncates multi-byte input on a character boundary", () => {
    const truncated = truncateContactAttributeValue(`a${EMOJI.repeat(600)}`);
    expect(Array.from(truncated)).toHaveLength(500);
    expect(truncated).toBe(`a${EMOJI.repeat(499)}`);
  });

  test("truncates a 9,000-character incompressible value", () => {
    const hex = Array.from({ length: 9000 }, (_, index) => ((index * 7919) % 16).toString(16)).join("");
    expect(truncateContactAttributeValue(hex)).toBe(hex.slice(0, 500));
  });

  describe("getContactIdentityAttributeLengthIssue", () => {
    test.each(["userId", "email"])("refuses an overlong %s, naming the key and the limit", (key) => {
      expect(getContactIdentityAttributeLengthIssue(key, "x".repeat(501))).toBe(
        `${key} must be at most 500 characters`
      );
    });

    test("accepts an identity of 500 characters, and any value that is not text", () => {
      expect(getContactIdentityAttributeLengthIssue("userId", "x".repeat(500))).toBeNull();
      expect(getContactIdentityAttributeLengthIssue("userId", 12345)).toBeNull();
      expect(getContactIdentityAttributeLengthIssue("userId", undefined)).toBeNull();
    });

    test("ignores custom attributes, which are truncated instead", () => {
      expect(getContactIdentityAttributeLengthIssue("plan", "x".repeat(9000))).toBeNull();
    });

    test("never echoes the value", () => {
      const value = `secret-${"x".repeat(600)}`;
      expect(getContactIdentityAttributeLengthIssue("userId", value)).not.toContain("secret");
    });
  });
});
