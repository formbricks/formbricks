import { describe, expect, test } from "vitest";
import { backupCodeAsTyped, generateBackupCodes, normalizeBackupCodeInput } from "./backup-codes";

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
    ["AbCdE-xY9z1", "AbCdE-xY9z1"],
    [" AbCdE xY9z1 ", "AbCdE-xY9z1"],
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

describe("backupCodeAsTyped", () => {
  test.each([
    ["ABCDE12345", "ABCDE-12345"],
    [" ABCDE 12345 ", "ABCDE-12345"],
    ["abcde-12345", "abcde-12345"],
    ["0123456789ABCDEF", "0123-4567-89AB-CDEF"],
    ["abc", "abc"],
  ])("shapes %j as %j, keeping its case", (input, stored) => {
    expect(backupCodeAsTyped(input)).toBe(stored);
  });
});

describe("generateBackupCodes", () => {
  test("makes 10 distinct codes of 16 lowercase hex characters, in the form they are stored and typed", () => {
    const codes = generateBackupCodes();

    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
      expect(normalizeBackupCodeInput(code.toUpperCase().replaceAll("-", ""))).toBe(code);
    }
  });
});
