import { describe, expect, test } from "vitest";
import { normalizeBackupCodeInput } from "./backup-code-input";

describe("normalizeBackupCodeInput", () => {
  test.each([
    ["abcde-12345", "abcde-12345"],
    ["abcde12345", "abcde-12345"],
    ["ABCDE-12345", "abcde-12345"],
    ["  abcde 12345  ", "abcde-12345"],
    ["ab-cde--123-45", "abcde-12345"],
    ["0123-4567-89ab-cdef", "0123-4567-89ab-cdef"],
    ["0123456789ABCDEF", "0123-4567-89ab-cdef"],
    [" 01234567 89abcdef ", "0123-4567-89ab-cdef"],
    ["01234-56789-abcde-f", "0123-4567-89ab-cdef"],
  ])("cleans %j up to the stored form %j", (input, stored) => {
    expect(normalizeBackupCodeInput(input)).toBe(stored);
  });

  test.each(["", "abc", "abcde-1234", "abcde-123456", "0123-4567-89ab-cdef0", " abc "])(
    "passes %j through as typed: it can't be a code, so Better Auth fails it and counts it",
    (input) => {
      expect(normalizeBackupCodeInput(input)).toBe(input);
    }
  );
});
