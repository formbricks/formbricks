import { describe, expect, test } from "vitest";
import { getSurveyInviteStatus } from "./status";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const EARLIER = new Date("2026-12-01T12:00:00.000Z");
const LATER = new Date("2026-12-10T12:00:00.000Z");

const NOTHING = {
  openedAt: null,
  startedAt: null,
  completedAt: null,
  revokedAt: null,
  expiresAt: null,
};

describe("getSurveyInviteStatus (ADR 0069)", () => {
  test("an invite nothing happened to is created", () => {
    expect(getSurveyInviteStatus(NOTHING, NOW)).toBe("created");
  });

  test("an invite whose survey a browser loaded is opened", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, openedAt: EARLIER }, NOW)).toBe("opened");
  });

  test("an invite with a response is started", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, openedAt: EARLIER, startedAt: EARLIER }, NOW)).toBe("started");
  });

  test("an invite whose expiry has passed is expired, also when it was started", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, expiresAt: EARLIER }, NOW)).toBe("expired");
    expect(getSurveyInviteStatus({ ...NOTHING, startedAt: EARLIER, expiresAt: EARLIER }, NOW)).toBe(
      "expired"
    );
  });

  test("an expiry that has not passed changes nothing", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, startedAt: EARLIER, expiresAt: LATER }, NOW)).toBe("started");
  });

  test("an invite is expired at the instant of its expiry", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, expiresAt: NOW }, NOW)).toBe("expired");
  });

  test("revoked wins over expired", () => {
    expect(getSurveyInviteStatus({ ...NOTHING, revokedAt: EARLIER, expiresAt: EARLIER }, NOW)).toBe(
      "revoked"
    );
  });

  test("completed wins over everything, so passing the expiry or a later revoke changes nothing", () => {
    expect(
      getSurveyInviteStatus(
        { openedAt: EARLIER, startedAt: EARLIER, completedAt: EARLIER, revokedAt: NOW, expiresAt: EARLIER },
        NOW
      )
    ).toBe("completed");
  });
});
