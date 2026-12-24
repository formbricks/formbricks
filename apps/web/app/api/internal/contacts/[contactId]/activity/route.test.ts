import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getContactInWorkspace: vi.fn(),
  getUserVisibleSurveyWhere: vi.fn(),
  getUserWritableSurveyWhere: vi.fn(),
  findSurveys: vi.fn(),
  getResponsesByContactId: vi.fn(),
  getDisplaysByContactId: vi.fn(),
  getSurveysByIds: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({ prisma: { survey: { findMany: mocks.findSurveys } } }));
vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromSurveyId: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contacts", () => ({
  ContactInSharedDirectoryError: class extends Error {},
  deleteContactInWorkspace: vi.fn(),
  getContactInWorkspace: mocks.getContactInWorkspace,
}));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  getUserVisibleSurveyWhere: mocks.getUserVisibleSurveyWhere,
  getUserWritableSurveyWhere: mocks.getUserWritableSurveyWhere,
}));
vi.mock("@/lib/response/service", () => ({ getResponsesByContactId: mocks.getResponsesByContactId }));
vi.mock("@/lib/display/service", () => ({ getDisplaysByContactId: mocks.getDisplaysByContactId }));
vi.mock("@/lib/survey/service", () => ({ getSurveysByIds: mocks.getSurveysByIds }));
vi.mock("@/modules/ee/contacts/lib/contacts-csv-upload", () => ({ createContactsFromCSV: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/update-contact-attributes", () => ({ updateContactAttributes: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/contact-survey-link", () => ({ getContactSurveyLink: vi.fn() }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));
// `vitestSetup.ts` mocks `createHash`, which the cursor's contact and workspace binding is made of.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const CONTACT_ID = "clcontact1111111111111111";
const OTHER_CONTACT_ID = "clcontact2222222222222222";
const SURVEY_ID = "clsurvey11111111111111111";
const VISIBLE_SURVEY_WHERE = { OR: [{ visibility: "workspace" }, { createdBy: USER_ID }] };

const list = (query: string, contactId = CONTACT_ID) =>
  GET(
    new NextRequest(`http://localhost/api/internal/contacts/${contactId}/activity?${query}`, {
      method: "GET",
      headers: SAME_ORIGIN_HEADERS,
    }),
    { params: Promise.resolve({ contactId }) }
  );

const minute = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));
const response = (n: number) => ({
  id: `clresp${String(n).padStart(19, "0")}`,
  createdAt: minute(n),
  updatedAt: minute(n),
  surveyId: SURVEY_ID,
  tags: [],
});
const display = (n: number) => ({
  id: `cldisp${String(n).padStart(19, "0")}`,
  createdAt: minute(n),
  surveyId: SURVEY_ID,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getContactInWorkspace.mockResolvedValue({ id: CONTACT_ID });
  mocks.getUserVisibleSurveyWhere.mockResolvedValue(VISIBLE_SURVEY_WHERE);
  mocks.getUserWritableSurveyWhere.mockResolvedValue({ writable: true });
  mocks.findSurveys.mockResolvedValue([{ id: SURVEY_ID }]);
  mocks.getSurveysByIds.mockResolvedValue([{ id: SURVEY_ID, name: "Survey", createdAt: minute(0) }]);
  // A page and one of each, newest first, alternating a minute apart: more than one page combined.
  mocks.getResponsesByContactId.mockResolvedValue(
    Array.from({ length: 26 }, (_, i) => response(100 - i * 2))
  );
  mocks.getDisplaysByContactId.mockResolvedValue(Array.from({ length: 26 }, (_, i) => display(99 - i * 2)));
});

describe("GET /api/internal/contacts/{contactId}/activity (ENG-7962)", () => {
  test("answers 25 items, responses and displays combined, with a cursor to the next page", async () => {
    const res = await list(`workspaceId=${WORKSPACE_ID}`);

    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.responses).toHaveLength(13);
    expect(data.displays).toHaveLength(12);
    expect(data.responses[0]).toMatchObject({ id: response(100).id, createdAt: minute(100).toISOString() });
    expect(data.displays[0]).toEqual({ ...display(99), createdAt: minute(99).toISOString() });
    expect(data.surveys).toEqual([{ id: SURVEY_ID, name: "Survey", createdAt: minute(0).toISOString() }]);
    expect(data.writableSurveyIds).toEqual([SURVEY_ID]);
    expect(mocks.findSurveys).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [SURVEY_ID] }, workspaceId: WORKSPACE_ID, AND: [{ writable: true }] },
      })
    );
    expect(typeof data.nextCursor).toBe("string");
    expect(mocks.getResponsesByContactId).toHaveBeenCalledWith(
      CONTACT_ID,
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE,
      {
        take: 26,
        order: "desc",
        after: null,
      }
    );
  });

  test("the next page starts after the last item and keeps the caller's survey visibility", async () => {
    const first = (await (await list(`workspaceId=${WORKSPACE_ID}`)).json()).data;
    vi.clearAllMocks();
    mocks.getResponsesByContactId.mockResolvedValue([]);
    mocks.getDisplaysByContactId.mockResolvedValue([]);

    const res = await list(`workspaceId=${WORKSPACE_ID}&cursor=${first.nextCursor}`);

    expect(res.status).toBe(200);
    // Minutes 100 down to 76: the 25th item of the first page is response 76.
    const keyset = { take: 26, order: "desc", after: { createdAt: minute(76), id: response(76).id } };
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
    expect(mocks.getResponsesByContactId).toHaveBeenCalledWith(
      CONTACT_ID,
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE,
      keyset
    );
    expect(mocks.getDisplaysByContactId).toHaveBeenCalledWith(
      CONTACT_ID,
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE,
      keyset
    );
    expect((await res.json()).data.nextCursor).toBeNull();
  });

  test("oldest first reads both tables in ascending order", async () => {
    await list(`workspaceId=${WORKSPACE_ID}&order=asc`);

    expect(mocks.getDisplaysByContactId).toHaveBeenCalledWith(
      CONTACT_ID,
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE,
      {
        take: 26,
        order: "asc",
        after: null,
      }
    );
  });

  test.each([
    ["is malformed", () => "not-a-cursor", ""],
    ["was issued for the other order", (cursor: string) => cursor, "&order=asc"],
  ])("answers 400 naming the cursor when it %s", async (_label, cursorOf, extra) => {
    const first = (await (await list(`workspaceId=${WORKSPACE_ID}`)).json()).data;
    mocks.getResponsesByContactId.mockClear();

    const res = await list(`workspaceId=${WORKSPACE_ID}&cursor=${cursorOf(first.nextCursor)}${extra}`);

    expect(res.status).toBe(400);
    expect((await res.json()).invalid_params).toEqual([{ name: "cursor", reason: expect.any(String) }]);
    expect(mocks.getResponsesByContactId).not.toHaveBeenCalled();
  });

  test("answers 400 for a cursor issued for another contact", async () => {
    const first = (await (await list(`workspaceId=${WORKSPACE_ID}`)).json()).data;

    const res = await list(`workspaceId=${WORKSPACE_ID}&cursor=${first.nextCursor}`, OTHER_CONTACT_ID);

    expect(res.status).toBe(400);
  });

  test("answers the uniform 403 to a caller who can't read the workspace, before reading anything", async () => {
    mocks.can.mockResolvedValue(false);

    const res = await list(`workspaceId=${WORKSPACE_ID}`);

    expect(res.status).toBe(403);
    expect(mocks.can.mock.calls[0].slice(1)).toEqual([
      "workspace.read",
      { type: "workspace", id: WORKSPACE_ID },
    ]);
    expect(mocks.getResponsesByContactId).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a contact that isn't in the workspace's directory", async () => {
    mocks.getContactInWorkspace.mockResolvedValue(null);

    const res = await list(`workspaceId=${WORKSPACE_ID}`);

    expect(res.status).toBe(403);
    expect(mocks.getContactInWorkspace).toHaveBeenCalledWith(CONTACT_ID, WORKSPACE_ID);
    expect(mocks.getResponsesByContactId).not.toHaveBeenCalled();
  });

  test("rejects an unknown query parameter", async () => {
    const res = await list(`workspaceId=${WORKSPACE_ID}&limit=1000`);

    expect(res.status).toBe(400);
  });
});
