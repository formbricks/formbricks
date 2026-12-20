import { describe, expect, test } from "vitest";
import { ZUser } from "./users";

const baseUser = {
  id: "cld1234567890abcdef123456",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  lastLoginAt: null,
  isActive: true,
  name: "John Doe",
  email: "john@example.com",
  role: "member",
};

describe("ZUser", () => {
  test("accepts a user who has not logged in yet", () => {
    expect(ZUser.parse(baseUser).lastLoginAt).toBeNull();
  });

  test("accepts a timestamp for a user who has logged in", () => {
    const lastLoginAt = new Date("2026-01-02T00:00:00.000Z");

    expect(ZUser.parse({ ...baseUser, lastLoginAt }).lastLoginAt).toEqual(lastLoginAt);
  });
});
