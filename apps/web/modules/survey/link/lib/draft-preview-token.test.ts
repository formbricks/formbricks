import jwt from "jsonwebtoken";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createDraftPreviewToken, verifyDraftPreviewToken } from "./draft-preview-token";
import { createLinkSurveyPinToken } from "./pin-token";

const SECRET = vi.hoisted(() => "test-secret-at-least-32-chars-long!!");
vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => ({ AUTH_SECRET: SECRET }));

const DRAFT_ID = "draft00000000000000000001";

afterEach(() => {
  vi.useRealTimers();
});

describe("verifyDraftPreviewToken", () => {
  test("accepts a token only for the draft it was made for", () => {
    const token = createDraftPreviewToken(DRAFT_ID);
    expect(verifyDraftPreviewToken(token, DRAFT_ID)).toBe(true);
    expect(verifyDraftPreviewToken(token, "draft00000000000000000002")).toBe(false);
  });

  test("refuses a missing, foreign or other-purpose token", () => {
    expect(verifyDraftPreviewToken(undefined, DRAFT_ID)).toBe(false);
    const claims = { distributionId: DRAFT_ID, purpose: "distribution_draft_preview" };
    expect(verifyDraftPreviewToken(jwt.sign(claims, "another-secret"), DRAFT_ID)).toBe(false);
    expect(verifyDraftPreviewToken(createLinkSurveyPinToken("survey", DRAFT_ID), DRAFT_ID)).toBe(false);
  });

  test("expires after an hour", () => {
    vi.useFakeTimers();
    const token = createDraftPreviewToken(DRAFT_ID);
    vi.advanceTimersByTime(59 * 60 * 1000);
    expect(verifyDraftPreviewToken(token, DRAFT_ID)).toBe(true);
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(verifyDraftPreviewToken(token, DRAFT_ID)).toBe(false);
  });
});
