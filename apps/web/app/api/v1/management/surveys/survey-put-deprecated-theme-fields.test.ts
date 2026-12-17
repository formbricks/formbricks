import { beforeEach, describe, expect, test, vi } from "vitest";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { can } from "@/lib/authorization";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { getSurvey, updateSurvey } from "@/lib/survey/service";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { PUT } from "./[surveyId]/route";

/**
 * ENG-7488 (option 2): the dead theme fields are deprecated, not removed, so a v1 client that still sends
 * them keeps getting 200 and the values are stored as sent. `withV1ApiWrapper` is reduced to its handler,
 * as in `survey-put-codes.test.ts`.
 */
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({ getOrganizationByWorkspaceId: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({
  createSurvey: vi.fn(),
  getSurvey: vi.fn(),
  updateSurvey: vi.fn(),
}));
vi.mock("@/app/api/v1/management/lib/workspace-resolver", () => ({ resolveBodyIds: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsSpamProtectionEnabled: vi.fn() }));
vi.mock("@/modules/survey/follow-ups/lib/utils", () => ({ getSurveyFollowUpsPermission: vi.fn() }));
vi.mock("@/modules/survey/lib/permission", () => ({ getExternalUrlsPermission: vi.fn() }));
vi.mock("@/app/api/v1/management/surveys/lib/surveys", () => ({ getSurveys: vi.fn() }));
vi.mock("@/app/api/v1/management/surveys/[surveyId]/lib/surveys", () => ({ deleteSurvey: vi.fn() }));
vi.mock("@/app/lib/api/legacy-environment-id", () => ({
  addLegacyEnvironmentId: vi.fn((value) => Promise.resolve(value)),
  addLegacyEnvironmentIdBestEffort: vi.fn((value) => Promise.resolve(value)),
  addLegacyEnvironmentIdToList: vi.fn((value) => Promise.resolve(value)),
}));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((value) => value) }));

const apiKey = { apiKeyId: "key_1", workspacePermissions: [], organizationId: "org_1" };

const put = (body: Record<string, unknown>) =>
  (PUT as unknown as (args: object) => Promise<{ response: Response }>)({
    req: new Request(`http://localhost/api/v1/management/surveys/${surveyFlowFixture.id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
    props: { params: Promise.resolve({ surveyId: surveyFlowFixture.id }) },
    authentication: apiKey,
  });

beforeEach(() => {
  vi.mocked(can).mockResolvedValue(true);
  vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
  vi.mocked(getSurvey).mockResolvedValue(surveyFlowFixture);
  vi.mocked(updateSurvey).mockReset();
  vi.mocked(updateSurvey).mockImplementation((survey) => Promise.resolve(survey));
  vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({ id: "org_1" } as never);
});

describe("PUT /api/v1/management/surveys/[surveyId] with deprecated theme fields", () => {
  test("styling and workspaceOverwrites that send them answer 200 and are stored as sent", async () => {
    const styling = {
      overwriteThemeStyling: true,
      isDarkModeEnabled: true,
      fontFamily: "Inter, sans-serif",
      brandColor: { light: "#0f766e", dark: "#134e4a" },
      footerLinkColor: { light: "#334155", dark: "#cbd5e1" },
    };
    const workspaceOverwrites = { brandColor: "#0f766e", highlightBorderColor: "#1e40af" };

    const { response } = await put({ styling, workspaceOverwrites });

    expect(response.status).toBe(200);
    const sent = vi.mocked(updateSurvey).mock.calls[0][0];
    expect(sent.styling).toMatchObject(styling);
    expect(sent.workspaceOverwrites).toMatchObject(workspaceOverwrites);
  });
});
