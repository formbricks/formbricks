import { describe, expect, test } from "vitest";
import { formatBackupCodeInput } from "./backup-code-input";

describe("formatBackupCodeInput", () => {
  test.each([
    ["", ""],
    ["a1b2", "a1b2"],
    ["a1b2c", "a1b2-c"],
    ["a1b2c3d4e5f60718", "a1b2-c3d4-e5f6-0718"],
    ["A1B2C3D4E5F60718", "A1B2-C3D4-E5F6-0718"],
    ["A1B2 C3D4 E5F6 0718", "A1B2-C3D4-E5F6-0718"],
    ["a1b2-c3d4-e5f6-0718", "a1b2-c3d4-e5f6-0718"],
    ["a1b2c3d4e5f60718ffff", "a1b2-c3d4-e5f6-0718"],
    // A hyphen after five characters, but more hex than an old code holds.
    ["a1b2c-3d4e5f60718", "a1b2-c3d4-e5f6-0718"],
    ["a1b2c-3d4e5f", "a1b2-c3d4-e5f"],
    ["a1b2c-3d4e5ff", "a1b2-c3d4-e5ff"],
  ])("groups a new code in fours: %j → %j", (raw, formatted) => {
    expect(formatBackupCodeInput(raw)).toBe(formatted);
  });

  test.each([
    ["a1b2c-", "a1b2c-"],
    ["a1b2c-3", "a1b2c-3"],
    ["A1B2C-3D4E5", "A1B2C-3D4E5"],
    ["a1b2c-3d-4e5", "a1b2c-3d4e5"],
  ])("keeps the user's 5-5 grouping for an old code: %j → %j", (raw, formatted) => {
    expect(formatBackupCodeInput(raw)).toBe(formatted);
  });

  /** What the field shows after typing `keys` one at a time, each keystroke appended to what it shows. */
  const typeInto = (keys: string) =>
    Array.from(keys).reduce((shown, key) => formatBackupCodeInput(shown + key), "");

  test("typing an old code keeps its hyphen, though the field had grouped the first four", () => {
    expect(typeInto("a1b2c")).toBe("a1b2-c");
    expect(typeInto("a1b2c-3d4e5")).toBe("a1b2c-3d4e5");
  });

  test("typing a new code groups it in fours", () => {
    expect(typeInto("a1b2c3d4e5f60718")).toBe("a1b2-c3d4-e5f6-0718");
    expect(typeInto("a1b2-c3d4-e5f6-0718")).toBe("a1b2-c3d4-e5f6-0718");
  });

  test.each([["a1b2-zzz-c3"], ["Abcde-Fghij"], ["abcdeFGHIJ"]])(
    "leaves a code with letters past f as typed, case included: %j",
    (raw) => {
      expect(formatBackupCodeInput(raw)).toBe(raw);
    }
  );

  test("typing a code Better Auth generated keeps every character and its case", () => {
    // Its first letters are hex, so the field groups them until the first letter past f.
    expect(typeInto("AbcdeFghij").replaceAll("-", "")).toBe("AbcdeFghij");
    expect(typeInto("Abcde-Fghij")).toBe("Abcde-Fghij");
  });

  test("a hyphen anywhere but after five characters is regrouped as a new code", () => {
    expect(formatBackupCodeInput("a1b2-c3d4e")).toBe("a1b2-c3d4-e");
  });
});
