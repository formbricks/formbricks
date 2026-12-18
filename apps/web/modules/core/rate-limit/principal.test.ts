import { describe, expect, test } from "vitest";
import { getRateLimitPrincipal } from "./principal";

describe("getRateLimitPrincipal", () => {
  test("returns the API key id for an API-key principal", () => {
    expect(getRateLimitPrincipal({ apiKeyId: "api-key-1" })).toBe("api-key-1");
  });

  test("returns the user id for session and gateway user principals", () => {
    expect(getRateLimitPrincipal({ user: { id: "user-1" } })).toBe("user-1");
    expect(getRateLimitPrincipal({ userId: "user-2" })).toBe("user-2");
  });

  test("returns null without an authenticated principal", () => {
    expect(getRateLimitPrincipal(null)).toBeNull();
  });
});
