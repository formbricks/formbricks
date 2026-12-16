import { describe, expect, test } from "vitest";
import { SERVER_ENV_SCHEMA } from "./server-schema";

describe("SIGNUP_BLOCKED_DOMAINS", () => {
  test.each([undefined, "", "  "])("leaves the list empty for %j", (value) => {
    expect(SERVER_ENV_SCHEMA.SIGNUP_BLOCKED_DOMAINS.parse(value)).toEqual([]);
  });

  test.each(["blocked.example..", "*.blocked.example", "example", "user@blocked.example"])(
    "rejects the entire list when it contains %s",
    (entry) => {
      expect(SERVER_ENV_SCHEMA.SIGNUP_BLOCKED_DOMAINS.safeParse(`first.example,${entry}`).success).toBe(
        false
      );
    }
  );
});
