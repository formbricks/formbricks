import type { TApplyRateLimitStub } from "@/app/api/internal/lib/__mocks__/rate-limit";
import {
  SAVED_SURVEY_ID as SURVEY_ID,
  SAVED_SURVEY_WORKSPACE_ID as WORKSPACE_ID,
  buildSavedSurvey,
} from "@/modules/survey/editor/lib/__mocks__/saved-survey.mock";
import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { SAME_ORIGIN_REQUEST_HEADERS } from "@/app/api/v3/lib/test-utils";
import { PUT as PUT_DRAFT } from "../draft/route";
import { PUT } from "../route";

const mocks = vi.hoisted(() => {
  // Typed so a test can unset the key.
  const constants: { POSTHOG_KEY: string | undefined; IS_FORMBRICKS_SURVEYS_CONFIGURED: boolean } = {
    POSTHOG_KEY: "phc_test",
    IS_FORMBRICKS_SURVEYS_CONFIGURED: false,
  };
  return {
    constants,
    can: vi.fn<typeof import("@/lib/authorization").can>(),
    getSession: vi.fn(),
    applyRateLimit: vi.fn<TApplyRateLimitStub>(),
    queueAuditEvent: vi.fn(),
    capturePostHogEvent: vi.fn<typeof import("@/lib/posthog").capturePostHogEvent>(),
    revalidatePath: vi.fn(),
    getOrganizationIdFromSurveyId: vi.fn(),
    getWorkspaceIdFromSurveyId: vi.fn(),
    checkSpamProtectionPermission: vi.fn(),
    getSurvey: vi.fn(),
    getOrganizationBilling: vi.fn(),
    getSurveyFollowUpsPermission: vi.fn(),
    checkExternalUrlsPermission: vi.fn(),
    updateSurvey: vi.fn(),
    updateSurveyDraft: vi.fn(),
    resolveSurveyActorContext: vi.fn(),
    getSurveyCount: vi.fn(),
    getUserVisibleSurveyWhere: vi.fn(),
    redactSurveySegmentForViewer: vi.fn(),
    assertNoAddedRestrictedSurveyReferences: vi.fn(),
  };
});

vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    get POSTHOG_KEY() {
      return mocks.constants.POSTHOG_KEY;
    },
    get IS_FORMBRICKS_SURVEYS_CONFIGURED() {
      return mocks.constants.IS_FORMBRICKS_SURVEYS_CONFIGURED;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromSurveyId: mocks.getOrganizationIdFromSurveyId,
  getWorkspaceIdFromSurveyId: mocks.getWorkspaceIdFromSurveyId,
}));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  getUserVisibleSurveyWhere: mocks.getUserVisibleSurveyWhere,
  resolveSurveyActorContext: mocks.resolveSurveyActorContext,
}));
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  redactSurveySegmentForViewer: mocks.redactSurveySegmentForViewer,
}));
vi.mock("@/modules/ee/contacts/segments/lib/helper", () => ({
  assertNoAddedRestrictedSurveyReferences: mocks.assertNoAddedRestrictedSurveyReferences,
}));
vi.mock("@/modules/survey/lib/permission", () => ({
  checkSpamProtectionPermission: mocks.checkSpamProtectionPermission,
}));
vi.mock("@/modules/survey/lib/survey", () => ({
  getSurvey: mocks.getSurvey,
  getOrganizationBilling: mocks.getOrganizationBilling,
}));
vi.mock("@/modules/survey/follow-ups/lib/utils", () => ({
  getSurveyFollowUpsPermission: mocks.getSurveyFollowUpsPermission,
}));
vi.mock("@/modules/survey/editor/lib/check-external-urls-permission", () => ({
  checkExternalUrlsPermission: mocks.checkExternalUrlsPermission,
}));
vi.mock("@/modules/survey/editor/lib/survey", () => ({
  updateSurvey: mocks.updateSurvey,
  updateSurveyDraft: mocks.updateSurveyDraft,
}));
vi.mock("@/modules/survey/list/lib/survey", () => ({ getSurveyCount: mocks.getSurveyCount }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const USER_ID = "cluser1111111111111111111";
export const ORG_ID = "clorg11111111111111111111";
export const ACTOR_CONTEXT = { kind: "user", userId: USER_ID };
export const VISIBLE_WHERE = { OR: [{ visibility: "workspace" }, { ownerId: USER_ID }] };

type TRoute = typeof PUT;

export const ROUTES = [
  ["PUT /api/internal/surveys/{surveyId}", PUT, `http://localhost/api/internal/surveys/${SURVEY_ID}`],
  [
    "PUT /api/internal/surveys/{surveyId}/draft",
    PUT_DRAFT,
    `http://localhost/api/internal/surveys/${SURVEY_ID}/draft`,
  ],
] as const;

/** Sends `body` as the editor does: JSON, so every date travels as an ISO string. */
export const send = (
  route: TRoute,
  url: string,
  body: unknown,
  { id = SURVEY_ID, headers = SAME_ORIGIN_REQUEST_HEADERS } = {}
) =>
  route(
    new NextRequest(url.replace(SURVEY_ID, id), {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ surveyId: id }) }
  );

export const save = (body: unknown, options?: Parameters<typeof send>[3]) =>
  send(PUT, ROUTES[0][2], body, options);

/** The stored survey a save is checked against: live, unless a test says otherwise. */
export const storedSurvey = (overrides: Partial<TSurvey> = {}) =>
  buildSavedSurvey({ status: "inProgress", publishOn: null, closeOn: null, ...overrides });

export const problem = async (response: Response) => (await response.json()) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.constants.POSTHOG_KEY = "phc_test";
  mocks.constants.IS_FORMBRICKS_SURVEYS_CONFIGURED = false;
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromSurveyId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(WORKSPACE_ID);
  mocks.getSurvey.mockResolvedValue(storedSurvey());
  mocks.getOrganizationBilling.mockResolvedValue({ plan: "free" });
  mocks.getSurveyFollowUpsPermission.mockResolvedValue(true);
  mocks.checkExternalUrlsPermission.mockResolvedValue(undefined);
  mocks.checkSpamProtectionPermission.mockResolvedValue(undefined);
  mocks.resolveSurveyActorContext.mockResolvedValue(ACTOR_CONTEXT);
  mocks.updateSurvey.mockImplementation((survey: TSurvey) =>
    Promise.resolve({ ...survey, updatedAt: new Date() })
  );
  mocks.updateSurveyDraft.mockImplementation((survey: TSurvey) =>
    Promise.resolve({
      ...survey,
      updatedAt: new Date(),
    })
  );
  mocks.getSurveyCount.mockResolvedValue(2);
  mocks.getUserVisibleSurveyWhere.mockResolvedValue(VISIBLE_WHERE);
  mocks.redactSurveySegmentForViewer.mockImplementation((survey: TSurvey) => Promise.resolve(survey));
  mocks.assertNoAddedRestrictedSurveyReferences.mockResolvedValue(undefined);
});

export { mocks };
