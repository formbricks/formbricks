import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ValidationError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import {
  NO_CONTACTS_IN_SEGMENT_ERROR_CODE,
  SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE,
} from "@/modules/ee/contacts/lib/personal-link-errors";
import type { TCreateSurveyInvitesResult } from "@/modules/survey-invites/lib/service";
import { POST } from "./route";
import type { TSurveySegmentInvitesResource } from "./schemas";

type TInviteBatch = { rows: { contact: { id: string }; expiresAt?: string }[] };
type TInviteResult = ReturnType<typeof madeFor> | Extract<TCreateSurveyInvitesResult, { ok: false }>;

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getOrganizationIdFromSurveyId: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  resolveSurveyActorContext: vi.fn(),
  getSegmentContactsForWorkspace: vi.fn(),
  getSurveyInviteSurvey: vi.fn(),
  createSurveyInvites: vi.fn<(input: TInviteBatch) => Promise<TInviteResult>>(),
  reserveRateLimitUsage: vi.fn(),
  settleRateLimitUsage: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromSurveyId: mocks.getOrganizationIdFromSurveyId }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mocks.getIsContactsEnabled }));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  resolveSurveyActorContext: mocks.resolveSurveyActorContext,
}));
vi.mock("@/modules/ee/contacts/lib/contacts", () => ({
  getSegmentContactsForWorkspace: mocks.getSegmentContactsForWorkspace,
}));
vi.mock("@/modules/survey-invites/lib/service", () => ({
  getSurveyInviteSurvey: mocks.getSurveyInviteSurvey,
  createSurveyInvites: mocks.createSurveyInvites,
}));
vi.mock("@/modules/survey-invites/lib/token", () => ({
  buildSurveyInviteLink: (tokenEncrypted: string) => `https://f.test/i/${tokenEncrypted}`,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
  applyIPRateLimit: vi.fn().mockResolvedValue(undefined),
  reserveRateLimitUsage: mocks.reserveRateLimitUsage,
  settleRateLimitUsage: mocks.settleRateLimitUsage,
}));
vi.mock("@/modules/core/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const SURVEY_ID = "clsurvey11111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const SEGMENT_ID = "clsegment1111111111111111";
const LINK_ID = "cldist1111111111111111111";
const EXPIRES_AT = "2027-01-31T00:00:00.000Z";
const memberActor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: USER_ID };
const survey = { id: SURVEY_ID, workspaceId: WORKSPACE_ID, type: "link", archived: false };

const contact = (index: number, attributes: Record<string, string> = {}) => ({
  contactId: `contact${index}`,
  attributes,
});

/** What `createSurveyInvites` returns for the rows it was given: one new invite per row. */
const madeFor = (input: TInviteBatch) => ({
  ok: true as const,
  invites: input.rows.map((row) => ({
    created: true,
    invite: {
      id: `invite-${row.contact.id}`,
      contactId: row.contact.id,
      tokenEncrypted: `token-${row.contact.id}`,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
    },
  })),
});

const invite = (body: unknown = { distributionId: LINK_ID, segmentId: SEGMENT_ID, expiresAt: EXPIRES_AT }) =>
  POST(
    new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/segment-invites`, {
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
  mocks.getOrganizationIdFromSurveyId.mockResolvedValue(ORG_ID);
  mocks.getIsContactsEnabled.mockResolvedValue(true);
  mocks.resolveSurveyActorContext.mockResolvedValue(memberActor);
  mocks.getSurveyInviteSurvey.mockResolvedValue(survey);
  mocks.reserveRateLimitUsage.mockResolvedValue({ reservation: true });
  mocks.settleRateLimitUsage.mockResolvedValue(undefined);
  mocks.getSegmentContactsForWorkspace.mockResolvedValue([
    contact(1, { userId: "u1", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" }),
    contact(2, { email: "=HYPERLINK()" }),
  ]);
  mocks.createSurveyInvites.mockImplementation((input) => Promise.resolve(madeFor(input)));
});

describe("POST /api/internal/surveys/{surveyId}/segment-invites", () => {
  test("makes one invite per contact of the segment on the Link and answers a CSV of their links", async () => {
    const response = await invite();

    expect(response.status).toBe(201);
    const { data } = (await response.json()) as { data: TSurveySegmentInvitesResource };
    expect(data.count).toBe(2);
    expect(data.fileName).toMatch(new RegExp(`^invites-${SURVEY_ID}-\\d+\\.csv$`));
    const [header, first, second] = data.csvContent.split("\n");
    expect(header).toBe(
      '"Formbricks Contact ID","User ID","First Name","Last Name","Email","Invite Link","Expires At"'
    );
    expect(first).toBe(
      `"contact1","u1","Ada","Lovelace","ada@example.com","https://f.test/i/token-contact1","${EXPIRES_AT}"`
    );
    // Spreadsheet formulas never evaluate.
    expect(second).toBe(
      `"contact2","","","","'=HYPERLINK()","https://f.test/i/token-contact2","${EXPIRES_AT}"`
    );

    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.write", {
      type: "survey",
      id: SURVEY_ID,
    });
    // ENG-6870: the segment is read with the caller's survey visibility, in the survey's workspace.
    expect(mocks.getSegmentContactsForWorkspace).toHaveBeenCalledWith(
      SEGMENT_ID,
      WORKSPACE_ID,
      memberActor,
      10_000
    );
    expect(mocks.createSurveyInvites).toHaveBeenCalledWith(
      expect.objectContaining({
        survey,
        organizationId: ORG_ID,
        distributionId: LINK_ID,
        source: "api",
        onContactNotFound: "reject",
        rows: [
          { contact: { id: "contact1" }, expiresAt: EXPIRES_AT },
          { contact: { id: "contact2" }, expiresAt: EXPIRES_AT },
        ],
      })
    );
    expect(mocks.reserveRateLimitUsage).toHaveBeenCalledWith(expect.anything(), expect.anything(), 2);
  });

  test("writes a large segment in batches of the create limit", async () => {
    mocks.getSegmentContactsForWorkspace.mockResolvedValue(
      Array.from({ length: 2_001 }, (_, index) => contact(index))
    );

    const response = await invite({ distributionId: LINK_ID, segmentId: SEGMENT_ID });

    expect(response.status).toBe(201);
    expect((await response.json()).data.count).toBe(2_001);
    expect(mocks.createSurveyInvites.mock.calls.map(([input]) => input.rows.length)).toEqual([1000, 1000, 1]);
    expect(mocks.createSurveyInvites.mock.calls[0][0].rows[0]).toEqual({ contact: { id: "contact0" } });
  });

  test("refuses a segment over 10,000 contacts and makes nothing", async () => {
    mocks.getSegmentContactsForWorkspace.mockResolvedValue(
      Array.from({ length: 10_001 }, (_, index) => contact(index))
    );

    const response = await invite();

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0]).toMatchObject({
      name: "segmentId",
      code: "limit_exceeded",
    });
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });

  test("takes a segment of exactly 10,000 contacts", async () => {
    mocks.getSegmentContactsForWorkspace.mockResolvedValue(
      Array.from({ length: 10_000 }, (_, index) => contact(index))
    );

    expect((await invite()).status).toBe(201);
    expect(mocks.createSurveyInvites).toHaveBeenCalledTimes(10);
  });

  test("refuses where Contacts isn't licensed, once the caller may edit the survey", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await invite();

    expect(response.status).toBe(403);
    expect(mocks.can).toHaveBeenCalled();
    expect(mocks.getSegmentContactsForWorkspace).not.toHaveBeenCalled();
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });

  test("refuses a caller who can't edit the survey before anything else", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await invite();

    expect(response.status).toBe(403);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });

  test("refuses a segment of another workspace with its error code", async () => {
    mocks.getSegmentContactsForWorkspace.mockRejectedValue(
      new ValidationError(SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE)
    );

    const response = await invite();

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE);
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });

  test("refuses an empty segment with its error code", async () => {
    mocks.getSegmentContactsForWorkspace.mockResolvedValue([]);

    const response = await invite();

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(NO_CONTACTS_IN_SEGMENT_ERROR_CODE);
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });

  test("answers 409 for an archived Link", async () => {
    mocks.createSurveyInvites.mockResolvedValue({ ok: false, reason: "distribution_archived" });

    const response = await invite();

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("distribution_archived");
  });

  test("answers 422 for a distribution that isn't a Link of the survey", async () => {
    mocks.createSurveyInvites.mockResolvedValue({ ok: false, reason: "distribution_not_link" });

    const response = await invite();

    expect(response.status).toBe(422);
    expect((await response.json()).invalid_params[0]).toMatchObject({ name: "distributionId" });
  });

  test("refuses an expiry that isn't a time with an offset", async () => {
    const response = await invite({ distributionId: LINK_ID, segmentId: SEGMENT_ID, expiresAt: "tomorrow" });

    expect(response.status).toBe(400);
    expect(mocks.createSurveyInvites).not.toHaveBeenCalled();
  });
});
