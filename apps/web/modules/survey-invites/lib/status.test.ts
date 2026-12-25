import { describe, expect, test } from "vitest";
import { getSurveyInviteStatus } from "./status";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const EARLIER = new Date("2026-12-01T12:00:00.000Z");
const LATER = new Date("2026-12-10T12:00:00.000Z");

describe("getSurveyInviteStatus (ADR 0115)", () => {
  test("the stored status is the status while the invite has no expiry", () => {
    for (const status of ["created", "opened", "started", "completed", "revoked"] as const) {
      expect(getSurveyInviteStatus({ status, expiresAt: null }, NOW)).toBe(status);
    }
  });

  test("an invite whose expiry has passed is expired, also when it was opened or started", () => {
    for (const status of ["created", "opened", "started"] as const) {
      expect(getSurveyInviteStatus({ status, expiresAt: EARLIER }, NOW)).toBe("expired");
    }
  });

  test("an expiry that has not passed changes nothing", () => {
    expect(getSurveyInviteStatus({ status: "started", expiresAt: LATER }, NOW)).toBe("started");
  });

  test("an invite is expired at the instant of its expiry", () => {
    expect(getSurveyInviteStatus({ status: "created", expiresAt: NOW }, NOW)).toBe("expired");
  });

  test("completed and revoked are final, so a passed expiry doesn't change them", () => {
    expect(getSurveyInviteStatus({ status: "completed", expiresAt: EARLIER }, NOW)).toBe("completed");
    expect(getSurveyInviteStatus({ status: "revoked", expiresAt: EARLIER }, NOW)).toBe("revoked");
  });
});
