import { describe, expect, test } from "vitest";
import { formatBackupCodeInput } from "./backup-code-input";

describe("formatBackupCodeInput", () => {
  test.each([
    ["", ""],
    ["a1b2", "a1b2"],
    ["a1b2c", "a1b2-c"],
    ["a1b2c3d4e5f60718", "a1b2-c3d4-e5f6-0718"],
    ["A1B2 C3D4 E5F6 0718", "a1b2-c3d4-e5f6-0718"],
    ["a1b2-c3d4-e5f6-0718", "a1b2-c3d4-e5f6-0718"],
    ["a1b2c3d4e5f60718ffff", "a1b2-c3d4-e5f6-0718"],
    ["a1b2-zzz-c3", "a1b2-c3"],
  ])("groups a new code in fours: %j → %j", (raw, formatted) => {
    expect(formatBackupCodeInput(raw)).toBe(formatted);
  });

  test.each([
    ["a1b2c-", "a1b2c-"],
    ["a1b2c-3", "a1b2c-3"],
    ["A1B2C-3D4E5", "a1b2c-3d4e5"],
    ["a1b2c-3d4e5ff", "a1b2c-3d4e5"],
    ["a1b2c-3d-4e5", "a1b2c-3d4e5"],
  ])("keeps the user's 5-5 grouping for an old code: %j → %j", (raw, formatted) => {
    expect(formatBackupCodeInput(raw)).toBe(formatted);
  });

  test("a hyphen anywhere but after five characters is regrouped as a new code", () => {
    expect(formatBackupCodeInput("a1b2-c3d4e")).toBe("a1b2-c3d4-e");
  });
});
