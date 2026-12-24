import { describe, expect, test } from "vitest";
import { getInviteExpiry, getInviteExpiryDay } from "./invite-expiry";

describe("getInviteExpiry", () => {
  test("an invite picked for a day works until that day ends, in the creator's time", () => {
    expect(getInviteExpiry(new Date(2027, 0, 31))).toBe(new Date(2027, 0, 31, 23, 59, 59, 999).toISOString());
  });

  test("no day means no expiry", () => {
    expect(getInviteExpiry(null)).toBeUndefined();
  });
});

describe("getInviteExpiryDay", () => {
  test("shows a stored expiry as its day in the picker", () => {
    expect(getInviteExpiryDay(new Date(2027, 0, 31, 23, 59, 59, 999).toISOString())).toEqual(
      new Date(2027, 0, 31)
    );
    expect(getInviteExpiryDay(null)).toBeNull();
  });
});
