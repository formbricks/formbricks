import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getSurveyInviteContactLabels: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/survey-invites/lib/contacts", () => ({
  getSurveyInviteContactLabels: mocks.getSurveyInviteContactLabels,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const SURVEY_ID = "clsurvey11111111111111111";
const CONTACT_ID = "clcontact1111111111111111";

const lookup = (body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/invite-contact-lookups`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ surveyId: SURVEY_ID }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getSurveyInviteContactLabels.mockResolvedValue([
    { id: CONTACT_ID, email: "ada@example.com", userId: null },
  ]);
});

describe("POST /api/internal/surveys/{surveyId}/invite-contact-lookups", () => {
  test("answers the contacts' labels to a caller who may read the survey's responses", async () => {
    const response = await lookup({ contactIds: [CONTACT_ID] });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([
      { id: CONTACT_ID, email: "ada@example.com", userId: null },
    ]);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.response_read", {
      type: "survey",
      id: SURVEY_ID,
    });
    expect(mocks.getSurveyInviteContactLabels).toHaveBeenCalledWith(SURVEY_ID, [CONTACT_ID]);
  });

  test("refuses a caller who can't read the survey's responses", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await lookup({ contactIds: [CONTACT_ID] })).status).toBe(403);
    expect(mocks.getSurveyInviteContactLabels).not.toHaveBeenCalled();
  });

  test("takes at most a page of 250 contacts", async () => {
    const ids = Array.from({ length: 251 }, (_, index) => `clcontact${String(index).padStart(16, "0")}`);

    expect((await lookup({ contactIds: ids.slice(0, 250) })).status).toBe(200);
    expect((await lookup({ contactIds: ids })).status).toBe(400);
  });
});
