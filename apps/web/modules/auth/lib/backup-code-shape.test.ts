import { describe, expect, test } from "vitest";
import {
  NEW_BACKUP_CODE_GROUPS,
  OLD_BACKUP_CODE_GROUPS,
  backupCodeLength,
  hyphenateBackupCode,
} from "./backup-code-shape";

describe("backup-code shapes", () => {
  test("old codes have 10 characters and new ones 16", () => {
    expect(backupCodeLength(OLD_BACKUP_CODE_GROUPS)).toBe(10);
    expect(backupCodeLength(NEW_BACKUP_CODE_GROUPS)).toBe(16);
  });

  test.each([
    ["abcde01234", OLD_BACKUP_CODE_GROUPS, "abcde-01234"],
    ["0123456789abcdef", NEW_BACKUP_CODE_GROUPS, "0123-4567-89ab-cdef"],
    ["0123456", NEW_BACKUP_CODE_GROUPS, "0123-456"],
    ["0123", NEW_BACKUP_CODE_GROUPS, "0123"],
    ["", NEW_BACKUP_CODE_GROUPS, ""],
  ])("hyphenates %j as %j", (hex, groups, expected) => {
    expect(hyphenateBackupCode(hex, groups)).toBe(expected);
  });
});
