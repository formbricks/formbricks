import { describe, expect, test } from "vitest";
import {
  assertHarnessRedisUrl,
  assertNoRedisDbOverride,
  assertTestDatabaseName,
  isTestDatabaseName,
} from "./test-database";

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

describe("assertHarnessRedisUrl", () => {
  test.each([
    "redis://localhost:6379/15",
    "redis://127.0.0.1:16379/15",
    "redis://[::1]:6379/15",
    "rediss://user:secret@localhost:6379/15",
  ])("accepts %s", (url) => {
    expect(assertHarnessRedisUrl(url, "flush")).toBe(url);
  });

  test.each([
    ["the app's database", "redis://localhost:6379/0"],
    ["no database, which is 0", "redis://localhost:6379"],
    ["the suffix in a fragment only", "redis://localhost:6379/0#/15"],
    ["the suffix in a query only", "redis://localhost:6379/0?label=/15"],
    ["a longer path", "redis://localhost:6379/0/15"],
    ["another database that ends in 15", "redis://localhost:6379/115"],
    ["a remote host", "redis://cache.example.com:6379/15"],
    ["a remote host that starts like a local one", "redis://localhost.example.com:6379/15"],
    ["another protocol", "http://localhost:6379/15"],
    ["not a URL", "/15"],
    ["no URL", undefined],
  ])("refuses %s", (_label, url) => {
    expect(() => assertHarnessRedisUrl(url, "flush the test Redis")).toThrow(
      /^Refusing to flush the test Redis: REDIS_URL is not database 15 on this machine/
    );
  });

  test("leaves the password out of the message", () => {
    expect(() => assertHarnessRedisUrl("redis://user:hunter2@localhost:6379/0", "flush")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("hunter2") })
    );
  });
});

describe("assertNoRedisDbOverride", () => {
  test.each([undefined, "", "15"])("accepts %j", (value) => {
    expect(() => assertNoRedisDbOverride(value)).not.toThrow();
  });

  test.each(["0", "7", "015"])("refuses %j", (value) => {
    expect(() => assertNoRedisDbOverride(value)).toThrow(/^TEST_REDIS_DB is no longer supported/);
  });
});
