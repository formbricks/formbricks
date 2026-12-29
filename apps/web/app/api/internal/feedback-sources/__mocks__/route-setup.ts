import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import type { TFeedbackSourceImportJobData } from "@formbricks/jobs";
import { AuthorizationError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, readJson } from "@/app/api/v3/lib/test-utils";
import { POST as CREATE } from "../route";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  findDataset: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  getFeedbackSourceScope: vi.fn(),
  getFeedbackSourceWithMappingsById: vi.fn(),
  createFeedbackSourceWithMappings: vi.fn(),
  updateFeedbackSourceWithMappings: vi.fn(),
  deleteFeedbackSource: vi.fn(),
  resolveFormbricksMappingsInput: vi.fn(),
  enqueueImport: vi.fn<(data: TFeedbackSourceImportJobData) => Promise<{ jobId: string }>>(),
  getSurvey: vi.fn(),
  assertVisible: vi.fn(),
  isUnifyEnabled: vi.fn(),
}));

vi.unmock("crypto");
vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: vi.fn() }));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@formbricks/database", () => ({ prisma: { feedbackDirectory: { findUnique: mocks.findDataset } } }));
vi.mock("@/lib/feedback-source/service", () => ({
  getFeedbackSourceScope: mocks.getFeedbackSourceScope,
  getFeedbackSourceWithMappingsById: mocks.getFeedbackSourceWithMappingsById,
  createFeedbackSourceWithMappings: mocks.createFeedbackSourceWithMappings,
  updateFeedbackSourceWithMappings: mocks.updateFeedbackSourceWithMappings,
  deleteFeedbackSource: mocks.deleteFeedbackSource,
}));
vi.mock("@/lib/feedback-source/mappings", () => ({
  resolveFormbricksMappingsInput: mocks.resolveFormbricksMappingsInput,
}));
vi.mock("@formbricks/jobs", () => ({ enqueueFeedbackSourceImportJob: mocks.enqueueImport }));
vi.mock("@/lib/feedback-source/import", { spy: true });
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
vi.mock("@/lib/survey/visibility/outbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/survey/visibility/outbound")>()),
  assertNewlyAttachedSurveysWorkspaceVisible: mocks.assertVisible,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsFeedbackDirectoriesEnabled: mocks.isUnifyEnabled,
}));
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
export const WORKSPACE_ID = "clwork1111111111111111111";
export const DATASET_ID = "cldata1111111111111111111";
export const SOURCE_ID = "clsrc11111111111111111111";
export const SURVEY_ID = "clsurv1111111111111111111";

export const actor = { type: "user", id: USER_ID };
export const scope = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE_ID,
  feedbackDirectoryId: DATASET_ID,
  type: "formbricks_survey",
  formbricksMappings: [{ surveyId: SURVEY_ID }],
  ...overrides,
});
export const MAPPINGS = { type: "formbricks", mappings: [] };

export type TOptions = { headers?: Record<string, string> };
export const send = (method: string, url: string, body?: unknown, { headers }: TOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      // A test that names its own headers sends only those, so it can drop the same-origin one.
      ...(headers ?? SAME_ORIGIN_HEADERS),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const base = "http://localhost/api/internal/feedback-sources";

export const formbricksSource = {
  source: { name: "Onboarding", type: "formbricks_survey", feedbackDirectoryId: DATASET_ID },
  formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"] }],
};
export const create = (body: unknown = formbricksSource, options?: TOptions) =>
  CREATE(send("POST", `${base}?workspaceId=${WORKSPACE_ID}`, body, options), {
    params: Promise.resolve({}),
  });
export const importSource = (elementIds: string[]) => ({
  id: SOURCE_ID,
  ...scope(),
  importMode: "completedOnly",
  formbricksMappings: elementIds.map((elementId, index) => ({
    id: `mapping-${index}`,
    surveyId: SURVEY_ID,
    elementId,
    hubFieldType: "text",
    customFieldLabel: null,
  })),
});

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
export const withoutRequestId = async (response: Response) => {
  const { requestId: _requestId, ...rest } = await readJson(response);
  return rest;
};
/** Refuse exactly one authorization action. */
export const refuse = (refused: string) =>
  mocks.assertCan.mockImplementation((_actor: unknown, action: string) => {
    if (action === refused) return Promise.reject(new AuthorizationError("Not authorized"));
    return Promise.resolve();
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORG_ID,
    })
  );
  mocks.findDataset.mockResolvedValue({
    organizationId: ORG_ID,
    workspaces: [{ workspaceId: WORKSPACE_ID }],
  });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getFeedbackSourceScope.mockResolvedValue(scope());
  mocks.getFeedbackSourceWithMappingsById.mockResolvedValue(importSource(["q1"]));
  mocks.createFeedbackSourceWithMappings.mockResolvedValue({ id: SOURCE_ID, name: "Onboarding" });
  mocks.updateFeedbackSourceWithMappings.mockResolvedValue({ id: SOURCE_ID, name: "Renamed" });
  mocks.deleteFeedbackSource.mockResolvedValue({ id: SOURCE_ID, name: "Onboarding" });
  mocks.resolveFormbricksMappingsInput.mockResolvedValue(MAPPINGS);
  mocks.enqueueImport.mockResolvedValue({ jobId: "42" });
  mocks.getSurvey.mockResolvedValue({ id: SURVEY_ID, workspaceId: WORKSPACE_ID });
  mocks.assertVisible.mockResolvedValue(undefined);
  mocks.isUnifyEnabled.mockResolvedValue(true);
});

export { mocks };
