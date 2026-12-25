import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { POST as resetSurveySegment } from "@/app/api/internal/surveys/[surveyId]/segment/resets/route";
import { PUT as attachSurveySegment } from "@/app/api/internal/surveys/[surveyId]/segment/route";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildWritableSurveyWhere } from "@/lib/survey/visibility/predicate";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { POST as copySegment } from "../[segmentId]/copies/route";
import { DELETE, PATCH } from "../[segmentId]/route";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  can: vi.fn<typeof import("@/lib/authorization").can>(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn<(config: TRateLimitConfig, identifier: string) => Promise<void>>(),
  queueAuditEvent: vi.fn(),
  capturePostHogEvent: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  getOrganization: vi.fn(),
  getOrganizationIdFromSurveyId: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getWorkspaceIdFromSurveyId: vi.fn(),
  getSurveyWorkspaceIdMap: vi.fn(),
  getVisibleFilterSurveyIds: vi.fn(),
  getPrivateSegmentFilters: vi.fn(),
  getSegmentInWorkspace: vi.fn(),
  getOtherWorkspaceSurveyIds: vi.fn(),
  getWorkspaceContactDirectory: vi.fn(),
  createSegment: vi.fn(),
  updateSegment: vi.fn(),
  lockSegmentForFilterEdit: vi.fn(),
  deleteSegment: vi.fn(),
  cloneSegment: vi.fn(),
  resetSegmentInSurvey: vi.fn(),
  getSurveyRefsForWorkspace: vi.fn(),
  loadNewSegmentInSurvey: vi.fn(),
  getDistinctAttributeValues: vi.fn(),
  getUserVisibleSurveyWhere: vi.fn(),
  resolveSurveyActorContext: vi.fn(),
  restoreHiddenSegmentSurveyIds: vi.fn(),
  assertAddedSurveyInteractionSurveyIds: vi.fn(),
  assertNewSegmentSurveyInteractionSurveyIds: vi.fn(),
  getExistingWorkspaceSurveyIds: vi.fn(),
  getSurveyIdsTargetedThroughNesting: vi.fn(),
  assertSegmentSurveyFiltersVisible: vi.fn(),
  assertAddedSegmentSurveyFiltersVisible: vi.fn(),
  isPrivateSegmentOfHiddenSurvey: vi.fn(),
  checkForRecursiveSegmentFilter: vi.fn(),
  assertNoAddedPrivateSegmentReferences: vi.fn(),
  assertNoAddedRestrictedSurveyReferences: vi.fn(),
  redactSegmentsForViewer: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromSurveyId: mocks.getOrganizationIdFromSurveyId,
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromSurveyId: mocks.getWorkspaceIdFromSurveyId,
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  CONTACT_DIRECTORY_MISSING_MESSAGE: "A contact directory needs to be set up for this workspace.",
  ContactDirectoryMissingError: class extends Error {
    constructor() {
      super("A contact directory needs to be set up for this workspace.");
      this.name = "ContactDirectoryMissingError";
    }
  },
  getWorkspaceContactDirectory: mocks.getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId: async (workspaceId: string) =>
    ((await mocks.getWorkspaceContactDirectory(workspaceId)) as { id: string } | null)?.id ?? null,
}));
vi.mock("@/lib/organization/service", () => ({ getOrganization: mocks.getOrganization }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mocks.getIsContactsEnabled }));
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  cloneSegment: mocks.cloneSegment,
  createSegment: mocks.createSegment,
  deleteSegment: mocks.deleteSegment,
  getExistingWorkspaceSurveyIds: mocks.getExistingWorkspaceSurveyIds,
  getOtherWorkspaceSurveyIds: mocks.getOtherWorkspaceSurveyIds,
  getPrivateSegmentFilters: mocks.getPrivateSegmentFilters,
  getSegmentInWorkspace: mocks.getSegmentInWorkspace,
  getSurveyIdsTargetedThroughNesting: mocks.getSurveyIdsTargetedThroughNesting,
  getSurveyRefsForWorkspace: mocks.getSurveyRefsForWorkspace,
  getSurveyWorkspaceIdMap: mocks.getSurveyWorkspaceIdMap,
  getVisibleFilterSurveyIds: mocks.getVisibleFilterSurveyIds,
  redactSegmentsForViewer: mocks.redactSegmentsForViewer,
  resetSegmentInSurvey: mocks.resetSegmentInSurvey,
  updateSegment: mocks.updateSegment,
}));
// A filter change runs its recursion re-check and the write in one transaction (ENG-7746).
const FILTER_TX = vi.hoisted(() => ({ tx: "filter-edit" }));
vi.mock("@formbricks/database", () => ({
  prisma: { $transaction: vi.fn((run: (tx: unknown) => unknown) => Promise.try(run, FILTER_TX)) },
}));
vi.mock("@/modules/ee/contacts/segments/lib/helper", () => ({
  assertAddedSegmentSurveyFiltersVisible: mocks.assertAddedSegmentSurveyFiltersVisible,
  assertSegmentSurveyFiltersVisible: mocks.assertSegmentSurveyFiltersVisible,
  assertAddedSurveyInteractionSurveyIds: mocks.assertAddedSurveyInteractionSurveyIds,
  assertNewSegmentSurveyInteractionSurveyIds: mocks.assertNewSegmentSurveyInteractionSurveyIds,
  assertNoAddedPrivateSegmentReferences: mocks.assertNoAddedPrivateSegmentReferences,
  assertNoAddedRestrictedSurveyReferences: mocks.assertNoAddedRestrictedSurveyReferences,
  checkForRecursiveSegmentFilter: mocks.checkForRecursiveSegmentFilter,
  lockSegmentForFilterEdit: mocks.lockSegmentForFilterEdit,
  isPrivateSegmentOfHiddenSurvey: mocks.isPrivateSegmentOfHiddenSurvey,
  restoreHiddenSegmentSurveyIds: mocks.restoreHiddenSegmentSurveyIds,
}));
vi.mock("@/lib/survey/service", () => ({ loadNewSegmentInSurvey: mocks.loadNewSegmentInSurvey }));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  getUserVisibleSurveyWhere: mocks.getUserVisibleSurveyWhere,
  resolveSurveyActorContext: mocks.resolveSurveyActorContext,
}));
vi.mock("@/modules/ee/contacts/lib/contact-attributes", () => ({
  getDistinctAttributeValues: mocks.getDistinctAttributeValues,
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    targetId: "unknown",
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
export const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
export const SEGMENT_ID = "clsegment1111111111111111";
export const COPY_ID = "clsegment2222222222222222";
export const SURVEY_ID = "clsurvey11111111111111111";
export const SURVEY_2_ID = "clsurvey22222222222222222";
export const DIRECTORY_ID = "cldirectory11111111111111";
const DATE = new Date("2026-10-01T10:00:00.000Z");
export const HIDDEN_FILTERS_MESSAGE = "Segment filters reference a survey you don't have access to";

export const visibleWhere = { OR: [{ visibility: "workspace" }, { ownerId: USER_ID }] };
export const memberActor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: USER_ID,
};
/** What a connected survey is looked up with: seeing it is not enough, the caller must be able to edit it. */
export const writableWhere = buildWritableSurveyWhere(memberActor);

/** A filter tree the shared schema takes: one attribute filter. */
export const FILTERS = [
  {
    id: "clfilter0000000000000001",
    connector: null,
    resource: {
      id: "clresource00000000000001",
      root: { type: "attribute", contactAttributeKey: "plan" },
      qualifier: { operator: "equals" },
      value: "pro",
    },
  },
];

/** A filter change against the stored `FILTERS` (an edit that sends them back unchanged writes no filters). */
export const EDITED_FILTERS = [{ ...FILTERS[0], resource: { ...FILTERS[0].resource, value: "enterprise" } }];

export const storedSegment = (overrides: Record<string, unknown> = {}) => ({
  id: SEGMENT_ID,
  createdAt: DATE,
  updatedAt: DATE,
  title: "Power users",
  description: null,
  isPrivate: false,
  filters: FILTERS,
  workspaceId: WORKSPACE_ID,
  directoryId: DIRECTORY_ID,
  surveys: [SURVEY_ID],
  activeSurveys: [{ id: SURVEY_ID, name: "Restricted survey" }],
  inactiveSurveys: [],
  ...overrides,
});

export const serialized = (overrides: Record<string, unknown> = {}) => {
  const {
    activeSurveys: _active,
    inactiveSurveys: _inactive,
    directoryId: _directory,
    ...segment
  } = storedSegment(overrides);
  return { ...segment, createdAt: DATE.toISOString(), updatedAt: DATE.toISOString() };
};

const json = (
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = SAME_ORIGIN_HEADERS
) =>
  new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const BASE = "http://localhost/api/internal";
export const segmentProps = (segmentId = SEGMENT_ID) => ({ params: Promise.resolve({ segmentId }) }) as never;
const surveyProps = { params: Promise.resolve({ surveyId: SURVEY_ID }) } as never;

export const createBody = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE_ID,
  title: "Power users",
  description: "",
  isPrivate: false,
  filters: FILTERS,
  ...overrides,
});

export const create = (body: unknown, headers: Record<string, string> = SAME_ORIGIN_HEADERS) =>
  POST(json("POST", `${BASE}/segments`, body, headers), {});
// The workspace the page acts from: a segment belongs to a contact directory several workspaces may share.
export const IN_WORKSPACE = `?workspaceId=${WORKSPACE_ID}`;
export const update = (body: unknown, query = IN_WORKSPACE) =>
  PATCH(json("PATCH", `${BASE}/segments/${SEGMENT_ID}${query}`, body), segmentProps());
export const remove = (query = IN_WORKSPACE) =>
  DELETE(json("DELETE", `${BASE}/segments/${SEGMENT_ID}${query}`), segmentProps());
export const copy = (body: unknown = { surveyId: SURVEY_ID }) =>
  copySegment(json("POST", `${BASE}/segments/${SEGMENT_ID}/copies`, body), segmentProps());
export const attach = (body: unknown = { segmentId: SEGMENT_ID }) =>
  attachSurveySegment(json("PUT", `${BASE}/surveys/${SURVEY_ID}/segment`, body), surveyProps);
export const reset = () =>
  resetSurveySegment(json("POST", `${BASE}/surveys/${SURVEY_ID}/segment/resets`), surveyProps);

export const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);
export const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getIsContactsEnabled.mockResolvedValue(true);
  mocks.getOrganization.mockResolvedValue({ id: ORG_ID });
  mocks.getOrganizationIdFromSurveyId.mockResolvedValue(ORG_ID);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceContactDirectory.mockResolvedValue({ id: DIRECTORY_ID, matchingKey: "email" });
  mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([]);
  mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(WORKSPACE_ID);
  mocks.getSurveyWorkspaceIdMap.mockResolvedValue(
    new Map([
      [SURVEY_ID, WORKSPACE_ID],
      [SURVEY_2_ID, WORKSPACE_ID],
    ])
  );
  mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID, SURVEY_2_ID]));
  // The answer's surveys: those of the caller's workspace (by the workspace map a test sets) they may see.
  mocks.getVisibleFilterSurveyIds.mockImplementation(
    async (surveyIds: string[], { workspaceIds }: { workspaceIds: string[] }) => {
      const workspaceIdBySurveyId: Map<string, string> =
        await mocks.getSurveyWorkspaceIdMap.getMockImplementation()!(surveyIds);
      return new Set(surveyIds.filter((id) => workspaceIds.includes(workspaceIdBySurveyId.get(id) ?? "")));
    }
  );
  mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([]);
  mocks.getUserVisibleSurveyWhere.mockResolvedValue(visibleWhere);
  mocks.resolveSurveyActorContext.mockResolvedValue(memberActor);
  mocks.restoreHiddenSegmentSurveyIds.mockImplementation((filters: unknown) => Promise.resolve(filters));
  mocks.redactSegmentsForViewer.mockImplementation((segments: unknown) => Promise.resolve(segments));
  mocks.assertNoAddedRestrictedSurveyReferences.mockResolvedValue(undefined);
  mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment());
  mocks.getPrivateSegmentFilters.mockResolvedValue(undefined);
  mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(false);
  mocks.createSegment.mockResolvedValue(storedSegment());
  mocks.updateSegment.mockResolvedValue(storedSegment({ title: "Renamed" }));
  mocks.deleteSegment.mockResolvedValue(storedSegment());
  mocks.cloneSegment.mockResolvedValue(storedSegment({ id: COPY_ID, title: "Copy of Power users (1)" }));
  mocks.resetSegmentInSurvey.mockResolvedValue(
    storedSegment({ title: SURVEY_ID, isPrivate: true, filters: [] })
  );
  mocks.loadNewSegmentInSurvey.mockResolvedValue({ id: SURVEY_ID, segment: storedSegment() });
  mocks.getDistinctAttributeValues.mockResolvedValue(["free", "pro"]);
  mocks.getSurveyRefsForWorkspace.mockResolvedValue([
    { id: SURVEY_ID, name: "Onboarding", status: "inProgress", visibility: "workspace" },
  ]);
});

export { FILTER_TX, mocks };
