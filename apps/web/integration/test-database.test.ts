import { describe, expect, test } from "vitest";
import { assertTestDatabaseName, isTestDatabaseName } from "./test-database";

describe("assertTestDatabaseName", () => {
  test.each(["formbricks_ba_test", "formbricks_it_test", "x_test"])("accepts %s", (name) => {
    expect(assertTestDatabaseName(name, "reset")).toBe(name);
  });

  test.each([
    ["the development database", "formbricks"],
    ["the stack's old name", "formbricks_it"],
    ["the server's maintenance database", "postgres"],
    ["a suffix alone", "_test"],
    ["a suffix that is not at the end", "formbricks_test_copy"],
    ["a different case", "formbricks_TEST"],
    ["no name", undefined],
    ["a non-string", 42],
  ])("refuses %s", (_label, name) => {
    expect(isTestDatabaseName(name)).toBe(false);
    expect(() => assertTestDatabaseName(name, "reset the test database")).toThrow(
      /^Refusing to reset the test database: database .* does not end in "_test"/
    );
  });
});
