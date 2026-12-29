import { beforeEach, describe, expect, test, vi } from "vitest";
import { can } from "@/lib/authorization";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { handleApiError } from "@/modules/api/v2/lib/utils";
import { getWorkspaceId } from "@/modules/api/v2/management/lib/helper";
import { buildContactSurveyLink } from "@/modules/ee/contacts/lib/contact-survey-link";
import { getContactsInSegment } from "./lib/contact";
import { GET } from "./route";

vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/survey/visibility/actor-context", () => ({ resolveSurveyActorContext: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromSurveyId: vi.fn(() => Promise.resolve("org-1")),
}));
vi.mock("@/modules/api/v2/auth/authenticated-api-client", () => ({ authenticatedApiClient: vi.fn() }));
vi.mock("@/modules/api/v2/lib/response", () => ({
  responses: { successResponse: vi.fn((body: unknown) => Response.json(body)) },
}));
vi.mock("@/modules/api/v2/lib/utils", () => ({ handleApiError: vi.fn() }));
vi.mock("@/modules/api/v2/management/lib/helper", () => ({ getWorkspaceId: vi.fn() }));
vi.mock("./lib/contact", () => ({ getContactsInSegment: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/contact-survey-link", () => ({ buildContactSurveyLink: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsContactsEnabled: vi.fn(() => Promise.resolve(true)),
}));

const params = { surveyId: "survey-1", segmentId: "segment-1" };
const request = new Request("http://localhost/api/v2/management/surveys/survey-1/contact-links/segments/s");
const authentication = { apiKeyId: "key-1", type: "apiKey" };
const survey = { id: "survey-1", singleUse: null };

/** A key's permission, as `can` answers it: "read" holds read actions only, "write" holds both. */
const grant = (level: "read" | "write") =>
  vi.mocked(can).mockImplementation((_actor, action) => {
    const name = action;
    return Promise.resolve(name.endsWith(".read") || level === "write");
  });

describe("GET /management/surveys/{surveyId}/contact-links/segments/{segmentId}", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authenticatedApiClient).mockImplementation(async ({ handler }) =>
      handler({ authentication, parsedInput: { params, query: {} }, request } as never)
    );
    vi.mocked(getWorkspaceId).mockResolvedValue({ ok: true, data: { workspaceId: "workspace-1" } } as never);
    vi.mocked(handleApiError).mockImplementation((_req, error) =>
      Response.json(error, { status: error.type === "unauthorized" ? 401 : 400 })
    );
    vi.mocked(getContactsInSegment).mockResolvedValue({
      ok: true,
      data: { survey, data: [{ contactId: "contact-1", attributes: {} }], meta: { total: 1 } },
    } as never);
    vi.mocked(buildContactSurveyLink).mockReturnValue({ ok: true, data: "https://x/c/jwt" } as never);
  });

  test("refuses a read-only key and mints no link", async () => {
    grant("read");

    const response = await GET(request, { params: Promise.resolve(params) });

    expect(response.status).toBe(401);
    expect(getContactsInSegment).not.toHaveBeenCalled();
    expect(buildContactSurveyLink).not.toHaveBeenCalled();
  });

  test("requires write on the workspace and on the survey", async () => {
    grant("write");

    const response = await GET(request, { params: Promise.resolve(params) });

    expect(response.status).toBe(200);
    expect(vi.mocked(can).mock.calls.map(([, action, resource]) => [action, resource])).toEqual([
      ["workspace.write", { type: "workspace", id: "workspace-1" }],
      ["survey.write", { type: "survey", id: "survey-1" }],
    ]);
    expect(buildContactSurveyLink).toHaveBeenCalledExactlyOnceWith("contact-1", survey, undefined);
  });

  test("refuses a key that can write the workspace but not reach the survey", async () => {
    vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(action !== "survey.write"));

    const response = await GET(request, { params: Promise.resolve(params) });

    expect(response.status).toBe(401);
    expect(buildContactSurveyLink).not.toHaveBeenCalled();
  });

  test("builds every link on a page from the survey the segment read returned", async () => {
    grant("write");
    vi.mocked(getContactsInSegment).mockResolvedValue({
      ok: true,
      data: {
        survey,
        data: [
          { contactId: "contact-1", attributes: {} },
          { contactId: "contact-2", attributes: {} },
          { contactId: "contact-3", attributes: {} },
        ],
        meta: { total: 3 },
      },
    } as never);
    vi.mocked(buildContactSurveyLink).mockImplementation(
      (contactId) => ({ ok: true, data: `https://x/c/${contactId}` }) as never
    );

    const response = await GET(request, { params: Promise.resolve(params) });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: Array<{ contactId: string; surveyUrl: string }> };
    expect(body.data.map((link) => [link.contactId, link.surveyUrl])).toEqual([
      ["contact-1", "https://x/c/contact-1"],
      ["contact-2", "https://x/c/contact-2"],
      ["contact-3", "https://x/c/contact-3"],
    ]);
    for (const call of vi.mocked(buildContactSurveyLink).mock.calls) {
      expect(call[1]).toEqual(survey);
    }
  });
});
