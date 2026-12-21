import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import { GET as getAttributeValues } from "@/app/api/internal/contact-attribute-keys/[contactAttributeKeyId]/values/route";
import { POST as resetSurveySegment } from "@/app/api/internal/surveys/[surveyId]/segment/resets/route";
import { PUT as attachSurveySegment } from "@/app/api/internal/surveys/[surveyId]/segment/route";
import { GET as listFilterSurveys } from "@/app/api/internal/workspaces/[workspaceId]/segment-filter-surveys/route";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentRuleRefusedError,
  SegmentSurveysChangedError,
  lockedSegmentRuleChangedMessage,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { POST as copySegment } from "./[segmentId]/copies/route";
import { DELETE, GET, PATCH } from "./[segmentId]/route";
import { POST } from "./route";
import {
  SEGMENT_DESCRIPTION_MAX_LENGTH,
  SEGMENT_FILTER_NUMBER_MAX,
  SEGMENT_RELATIVE_DATE_AMOUNT_MAX,
  SEGMENT_TITLE_MAX_LENGTH,
} from "./schemas";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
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

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
const SEGMENT_ID = "clsegment1111111111111111";
const COPY_ID = "clsegment2222222222222222";
const SURVEY_ID = "clsurvey11111111111111111";
const SURVEY_2_ID = "clsurvey22222222222222222";
const KEY_ID = "clkey11111111111111111111";
const DIRECTORY_ID = "cldirectory11111111111111";
const DATE = new Date("2026-10-01T10:00:00.000Z");
const HIDDEN_FILTERS_MESSAGE = "Segment filters reference a survey you don't have access to";

const visibleWhere = { OR: [{ visibility: "workspace" }, { ownerId: USER_ID }] };
const memberActor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: USER_ID };

/** A filter tree the shared schema takes: one attribute filter. */
const FILTERS = [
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
const EDITED_FILTERS = [{ ...FILTERS[0], resource: { ...FILTERS[0].resource, value: "enterprise" } }];

const storedSegment = (overrides: Record<string, unknown> = {}) => ({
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

const serialized = (overrides: Record<string, unknown> = {}) => {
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

const BASE = "http://localhost/api/internal";
const segmentProps = (segmentId = SEGMENT_ID) => ({ params: Promise.resolve({ segmentId }) }) as never;
const surveyProps = { params: Promise.resolve({ surveyId: SURVEY_ID }) } as never;

const createBody = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE_ID,
  title: "Power users",
  description: "",
  isPrivate: false,
  filters: FILTERS,
  ...overrides,
});

const create = (body: unknown, headers: Record<string, string> = SAME_ORIGIN_HEADERS) =>
  POST(json("POST", `${BASE}/segments`, body, headers), {});
// The workspace the page acts from: a segment belongs to a contact directory several workspaces may share.
const IN_WORKSPACE = `?workspaceId=${WORKSPACE_ID}`;
const update = (body: unknown, query = IN_WORKSPACE) =>
  PATCH(json("PATCH", `${BASE}/segments/${SEGMENT_ID}${query}`, body), segmentProps());
const remove = (query = IN_WORKSPACE) =>
  DELETE(json("DELETE", `${BASE}/segments/${SEGMENT_ID}${query}`), segmentProps());
const copy = (body: unknown = { surveyId: SURVEY_ID }) =>
  copySegment(json("POST", `${BASE}/segments/${SEGMENT_ID}/copies`, body), segmentProps());
const attach = (body: unknown = { segmentId: SEGMENT_ID }) =>
  attachSurveySegment(json("PUT", `${BASE}/surveys/${SURVEY_ID}/segment`, body), surveyProps);
const reset = () =>
  resetSurveySegment(json("POST", `${BASE}/surveys/${SURVEY_ID}/segment/resets`), surveyProps);
const attributeValues = (query = IN_WORKSPACE) =>
  getAttributeValues(new NextRequest(`${BASE}/contact-attribute-keys/${KEY_ID}/values${query}`), {
    params: Promise.resolve({ contactAttributeKeyId: KEY_ID }),
  });
const filterSurveys = (query = "") =>
  listFilterSurveys(new NextRequest(`${BASE}/workspaces/${WORKSPACE_ID}/segment-filter-surveys${query}`), {
    params: Promise.resolve({ workspaceId: WORKSPACE_ID }),
  });

const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);
const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);
/** Workspace checks pass; the survey-level one answers `surveyAllowed`. */
const actAs = (surveyAllowed: boolean) =>
  mocks.can.mockImplementation((_actor, _action, resource: { type: string }) =>
    Promise.resolve(resource.type !== "survey" || surveyAllowed)
  );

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

describe("the segment write gate, shared by every write", () => {
  test.each([
    ["POST /segments", () => create(createBody())],
    ["PATCH /segments/{id}", () => update({ title: "Renamed" })],
    ["DELETE /segments/{id}", () => remove()],
    ["POST /segments/{id}/copies", () => copy()],
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /surveys/{id}/segment/resets", () => reset()],
  ])("%s authorizes the workspace, then charges its budget, then asks the licence", async (_label, call) => {
    await call();
    expect(checkedActions()[0]).toEqual(["workspace.write", { type: "workspace", id: WORKSPACE_ID }]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.getOrganization).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
  });

  test("answers the uniform 403 to a caller who can't write the workspace, before the budget and licence", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await create(createBody());

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("refuses without advanced targeting, with the reason", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Advanced targeting is not allowed for this organization");
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for an organization that is gone", async () => {
    mocks.getOrganization.mockResolvedValue(null);

    const response = await remove();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.deleteSegment).not.toHaveBeenCalled();
  });

  test.each([
    ["PATCH", () => update({ title: "Renamed" })],
    ["DELETE", () => remove()],
  ])(
    "%s answers the uniform 403 for a segment the workspace can't use, after authorizing it",
    async (_label, call) => {
      // Another directory's segment, another workspace's private one, or none at all.
      mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(checkedActions()).toEqual([["workspace.write", { type: "workspace", id: WORKSPACE_ID }]]);
      expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
      expect(mocks.updateSegment).not.toHaveBeenCalled();
      expect(mocks.deleteSegment).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["PATCH", () => update({ title: "Renamed" }, "")],
    ["DELETE", () => remove("")],
  ])("%s answers 400 without the workspace the page acts from", async (_label, call) => {
    expect((await call()).status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a workspace that doesn't exist", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );

    expect((await update({ title: "Renamed" })).status).toBe(403);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("answers 429 when the workspace's write budget is spent", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
        );
      }
      return Promise.resolve();
    });

    expect((await create(createBody())).status).toBe(429);
    expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await create(createBody(), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await create(createBody())).status).toBe(401);
  });

  // ENG-3282: every survey a mutation targets needs its own write permission.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach(), mocks.loadNewSegmentInSurvey],
    ["POST /segments/{id}/copies", () => copy(), mocks.cloneSegment],
    ["POST /surveys/{id}/segment/resets", () => reset(), mocks.resetSegmentInSurvey],
    ["POST /segments for a survey", () => create(createBody({ surveyId: SURVEY_ID })), mocks.createSegment],
  ] as const)("%s needs survey.write on the survey it targets", async (_label, call, mutation) => {
    actAs(false);
    const refused = await call();
    expect(refused.status).toBe(403);
    expect(checkedActions()).toContainEqual(["survey.write", { type: "survey", id: SURVEY_ID }]);
    expect(mutation).not.toHaveBeenCalled();

    actAs(true);
    expect((await call()).ok).toBe(true);
    expect(mutation).toHaveBeenCalledOnce();
  });
});

describe("POST /api/internal/segments", () => {
  test("refuses a tree that adds a nested private segment with 422 (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await create(createBody());

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      FILTERS,
      [],
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  // ENG-7756: a private create upserts the survey's private segment, so the tree it already stores is the
  // baseline: resending it must not read as adding its references.
  test("checks a private create against the stored tree it upserts", async () => {
    const stored = [{ id: "stored", connector: null, resource: FILTERS[0].resource }];
    mocks.getPrivateSegmentFilters.mockResolvedValueOnce(stored);

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    expect(mocks.getPrivateSegmentFilters).toHaveBeenCalledWith(WORKSPACE_ID, DIRECTORY_ID, SURVEY_ID);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    // And the write lands only while that tree is still stored.
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }) },
      { expectedDirectoryId: DIRECTORY_ID, expectedFilters: stored }
    );
  });

  test("answers a conflict when the stored tree changed since the check", async () => {
    mocks.createSegment.mockRejectedValueOnce(new SegmentSurveysChangedError());

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("The segment changed while saving. Reload and try again.");
  });

  // The baseline is only sound while the create is pinned to its directory. A workspace with none may be
  // moved into one before the write, so its tree is checked as new against the guard's wider case instead.
  test("checks a private create with no directory as new, whatever the stored tree holds", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);
    mocks.getPrivateSegmentFilters.mockResolvedValue([{ id: "stored" }]);

    const response = await create(createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    expect(mocks.getPrivateSegmentFilters).not.toHaveBeenCalled();
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(FILTERS, [], WORKSPACE_ID, null);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody({ isPrivate: true, title: SURVEY_ID, surveyId: SURVEY_ID }) },
      { expectedDirectoryId: null }
    );
  });

  test("creates the segment, audits it and captures it in PostHog", async () => {
    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(201);
    // The connected surveys' names never reach the browser.
    expect((await response.json()).data).toEqual(serialized());
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody(), surveyId: SURVEY_ID },
      { expectedDirectoryId: DIRECTORY_ID }
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: storedSegment(),
      })
    );
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "segment_created",
      { organization_id: ORG_ID, workspace_id: WORKSPACE_ID, is_private: false },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
  });

  test("makes a segment private unless told otherwise, titled with its survey's id", async () => {
    const { isPrivate: _isPrivate, ...body } = createBody({ title: SURVEY_ID, surveyId: SURVEY_ID });
    expect((await create(body)).status).toBe(201);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...body, isPrivate: true },
      // No row this survey may rewrite, so nothing to condition the write on.
      { expectedDirectoryId: DIRECTORY_ID }
    );
  });

  test("conditions the write on an existing private segment's empty tree", async () => {
    mocks.getPrivateSegmentFilters.mockResolvedValueOnce([]);

    const { isPrivate: _isPrivate, ...body } = createBody({ title: SURVEY_ID, surveyId: SURVEY_ID });
    expect((await create(body)).status).toBe(201);
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...body, isPrivate: true },
      { expectedDirectoryId: DIRECTORY_ID, expectedFilters: [] }
    );
  });

  test("connects no survey to a shared segment made without one", async () => {
    await create(createBody());
    expect(mocks.createSegment).toHaveBeenCalledWith(
      { ...createBody(), surveyId: "" },
      { expectedDirectoryId: DIRECTORY_ID }
    );
  });

  test("refuses a survey from another workspace with 422, once the caller may write to both", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(OTHER_WORKSPACE_ID);

    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Survey and segment are not in the same workspace");
    expect(mocks.can).toHaveBeenCalled();
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("answers 409 when the workspace already has a segment with that title", async () => {
    mocks.createSegment.mockRejectedValue(new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE));

    const response = await create(createBody());

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A segment with this title already exists in this contact directory."
    );
  });

  test("refuses a private segment that isn't titled with its survey's id as a 400, writing nothing", async () => {
    for (const body of [
      createBody({ isPrivate: true }),
      createBody({ isPrivate: true, surveyId: SURVEY_ID }),
      (({ isPrivate: _isPrivate, ...rest }) => rest)(createBody()),
    ]) {
      const response = await create(body);

      expect(response.status).toBe(400);
      expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "title" })]);
    }
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("lets any other database failure through as a 500", async () => {
    mocks.createSegment.mockRejectedValue(new DatabaseError("connection reset"));

    expect((await create(createBody())).status).toBe(500);
  });

  test("answers the uniform 403, not the workspace comparison, to a caller who can't write to the survey", async () => {
    mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(OTHER_WORKSPACE_ID);
    mocks.can.mockImplementation((_actor: unknown, action: string) =>
      Promise.resolve(action !== "survey.write")
    );

    const response = await create(createBody({ surveyId: SURVEY_ID }));

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("checks interaction filters against the caller's visibility, and the surveys nested segments read", async () => {
    await create(createBody());

    expect(mocks.assertNewSegmentSurveyInteractionSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.resolveSurveyActorContext).toHaveBeenCalledWith({ type: "user", id: USER_ID }, ORG_ID);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(FILTERS, WORKSPACE_ID, memberActor);
  });

  // ENG-6870: a caller may only save filters they could evaluate themselves.
  test("answers 422 with the reason for filters that read a survey hidden from the caller", async () => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValue(new InvalidInputError(HIDDEN_FILTERS_MESSAGE));

    const response = await create(createBody());

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.createSegment).not.toHaveBeenCalled();
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test.each([
    ["no filters", createBody({ filters: [] })],
    ["filters that aren't a filter tree", createBody({ filters: [{ id: "x" }] })],
    ["a title past the cap", createBody({ title: "a".repeat(SEGMENT_TITLE_MAX_LENGTH + 1) })],
    ["a title with a NUL character", createBody({ title: "seg\u0000ment" })],
    ["a description with a NUL character", createBody({ description: "a\u0000b" })],
    [
      "a description past the cap",
      createBody({ description: "a".repeat(SEGMENT_DESCRIPTION_MAX_LENGTH + 1) }),
    ],
    ["a workspace that isn't an id", createBody({ workspaceId: "workspace-1" })],
    ["an empty survey id", createBody({ surveyId: "" })],
    ["an unknown key", { ...createBody(), id: SEGMENT_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/internal/segments/{segmentId}", () => {
  test("saves the change and audits it from the segment as it was to the segment as saved", async () => {
    const response = await update({ title: "Renamed", description: null, isPrivate: false });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(serialized({ title: "Renamed" }));
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      {
        title: "Renamed",
        description: null,
        isPrivate: false,
      },
      { connectedSurveyIds: [SURVEY_ID] }
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        oldObject: storedSegment(),
        newObject: storedSegment({ title: "Renamed" }),
      })
    );
  });

  // ENG-7556: a private segment is its survey's targeting; the answer to an edit carries its filters.
  test("answers another survey's private segment with the uniform 403 when that survey is hidden", async () => {
    const privateSegment = storedSegment({ title: SURVEY_2_ID, isPrivate: true });
    mocks.getSegmentInWorkspace.mockResolvedValue(privateSegment);
    mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);
    // The hidden survey is not writable either: the hidden check must answer before the write check names it.
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set());

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.isPrivateSegmentOfHiddenSurvey).toHaveBeenCalledWith(privateSegment, memberActor);
    expect(mocks.getExistingWorkspaceSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("leaves isPrivate as stored when the body omits it, so saving a shared segment's filters keeps it shared", async () => {
    await update({ filters: EDITED_FILTERS });
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { filters: EDITED_FILTERS },
      // ENG-7269: a filter change lands only while the filters it was checked against are still stored.
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: FILTERS, expectedIsPrivate: false },
      FILTER_TX
    );
    // ENG-7746: under the locks a v3 edit takes, recursion is checked again in the write's transaction.
    expect(mocks.lockSegmentForFilterEdit).toHaveBeenCalledWith(FILTER_TX, {
      segmentId: SEGMENT_ID,
      scopeId: expect.any(String),
      filters: EDITED_FILTERS,
    });
    expect(mocks.checkForRecursiveSegmentFilter).toHaveBeenLastCalledWith(
      EDITED_FILTERS,
      SEGMENT_ID,
      WORKSPACE_ID,
      FILTER_TX
    );
    expect(mocks.lockSegmentForFilterEdit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.checkForRecursiveSegmentFilter.mock.invocationCallOrder.at(-1)!
    );
  });

  // ENG-1920: surveys are connected by id alone.
  test.each([
    ["a survey from another workspace", new Map([[SURVEY_2_ID, OTHER_WORKSPACE_ID]])],
    ["a survey id that doesn't resolve (no oracle)", new Map()],
  ])("refuses %s with 422", async (_label, workspaceIdBySurveyId) => {
    mocks.getSurveyWorkspaceIdMap.mockResolvedValue(workspaceIdBySurveyId);

    const response = await update({ surveys: [SURVEY_2_ID] });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Survey and segment are not in the same workspace");
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-7269: a segment's stored filters are the targeting of every survey it is connected to, so the
  // write needs `survey.write` on the stored ones as well as the ones the body connects.
  test("requires survey.write on the stored and newly connected surveys in one batched lookup", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set([SURVEY_ID]));

    const refused = await update({ surveys: [SURVEY_ID, SURVEY_2_ID] });

    expect(refused.status).toBe(403);
    expect((await refused.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    // SURVEY_ID is already connected: only the added SURVEY_2_ID must be in the caller's workspace.
    expect(mocks.getSurveyWorkspaceIdMap).toHaveBeenCalledWith([SURVEY_2_ID]);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledOnce();
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      visibleWhere
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();

    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledOnce();
  });

  // Decision 24: a shared segment may already target a survey of another workspace on the directory, and a
  // writer in any workspace of the directory may edit it, so only the caller's own surveys need survey.write.
  test("keeps a connected survey of another workspace, checks only the caller's, and answers only theirs", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    mocks.updateSegment.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    mocks.getSurveyWorkspaceIdMap.mockResolvedValue(
      new Map([
        [SURVEY_ID, WORKSPACE_ID],
        [SURVEY_2_ID, OTHER_WORKSPACE_ID],
      ])
    );
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    const response = await update({ surveys: [SURVEY_ID, SURVEY_2_ID] });

    expect(response.status).toBe(200);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID, SURVEY_2_ID]);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], visibleWhere);
    // The write stays guarded on every connected survey, the other workspace's included.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID, SURVEY_2_ID] },
      { connectedSurveyIds: [SURVEY_ID, SURVEY_2_ID], expectedFilters: FILTERS }
    );
    expect((await response.json()).data.surveys).toEqual([SURVEY_ID]);
  });

  test("leaves out another workspace's surveys a nesting segment reaches (decision 24)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], visibleWhere);
  });

  test("refuses a change when the caller cannot write a stored connected survey", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set());

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], visibleWhere);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("requires survey.write on the surveys of segments that nest this one", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set([SURVEY_ID]));

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenCalledWith(SEGMENT_ID);
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      visibleWhere
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-7797: the pre-check reads the nesting surveys before any lock. A survey the caller can't write,
  // attached to a segment nesting this one while the edit waited, must refuse it under the write's locks.
  test("re-checks the surveys of nesting segments in the write's transaction, after its locks", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    // Before the locks no segment nesting this one has a survey; under them SURVEY_2_ID is attached.
    mocks.getSurveyIdsTargetedThroughNesting.mockImplementation((_id: string, client?: unknown) =>
      Promise.resolve(client === FILTER_TX ? [SURVEY_2_ID] : [])
    );
    mocks.getExistingWorkspaceSurveyIds.mockImplementation((_workspaceId: string, surveyIds: string[]) =>
      Promise.resolve(new Set(surveyIds.filter((id) => id === SURVEY_ID)))
    );

    const response = await update({ filters: FILTERS });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(
      "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting."
    );
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenLastCalledWith(SEGMENT_ID, FILTER_TX);
    expect(mocks.lockSegmentForFilterEdit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getSurveyIdsTargetedThroughNesting.mock.invocationCallOrder.at(-1)!
    );
    // The re-check reads through the write's transaction, the connected survey included.
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenLastCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      visibleWhere,
      FILTER_TX
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("writes a filter change when the re-check under the locks finds every targeted survey writable", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.getSurveyIdsTargetedThroughNesting).toHaveBeenLastCalledWith(SEGMENT_ID, FILTER_TX);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenLastCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID, SURVEY_2_ID],
      FILTER_TX
    );
    expect(mocks.updateSegment).toHaveBeenCalledOnce();
  });

  test.each([
    ["no filters", { title: "Renamed" }],
    // The editor sends the stored filters back with a rename.
    ["the stored filters", { title: "Renamed", filters: FILTERS }],
  ])("skips the nesting lookup for a body with %s (ENG-7269)", async (_label, body) => {
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update(body)).status).toBe(200);
    expect(mocks.getSurveyIdsTargetedThroughNesting).not.toHaveBeenCalled();
    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], visibleWhere);
    // Unchanged filters are not written back, so a concurrent filter change isn't undone by a rename.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      { connectedSurveyIds: [SURVEY_ID] }
    );
  });

  test("guards the write on the directly connected surveys only, not the nesting ones", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: [] }));
    mocks.getSurveyIdsTargetedThroughNesting.mockResolvedValue([SURVEY_2_ID]);

    expect((await update({ filters: FILTERS })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      expect.anything(),
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: [], expectedIsPrivate: false },
      FILTER_TX
    );
  });

  test("checks the edited tree against the stored one for added private references (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      expect.anything(),
      storedSegment().filters,
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("checks the target surveys before validating the filters", async () => {
    mocks.getExistingWorkspaceSurveyIds.mockResolvedValueOnce(new Set());

    expect((await update({ filters: EDITED_FILTERS })).status).toBe(403);
    expect(mocks.assertAddedSurveyInteractionSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("scopes the connected-survey lookup to the workspace where the caller sees every survey", async () => {
    mocks.getUserVisibleSurveyWhere.mockResolvedValue({});

    await update({ surveys: [SURVEY_ID], filters: EDITED_FILTERS });

    expect(mocks.getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID], {});
    expect(mocks.assertAddedSurveyInteractionSurveyIds).toHaveBeenCalled();
    expect(mocks.restoreHiddenSegmentSurveyIds).not.toHaveBeenCalled();
  });

  test("does not look up surveys when the segment has none and the body connects none", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [] }));

    expect((await update({ title: "Renamed" })).status).toBe(200);

    expect(mocks.getExistingWorkspaceSurveyIds).not.toHaveBeenCalled();
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      { connectedSurveyIds: [] }
    );
  });

  test("answers 409 when a survey was connected after the check", async () => {
    mocks.updateSegment.mockRejectedValue(new SegmentSurveysChangedError());

    const response = await update({ title: "Renamed" });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("The segment changed while saving. Reload and try again.");
  });

  test("checks the ids the caller added and keeps the stored ones they can't see", async () => {
    const stored = [{ id: "clfilter0000000000000009", connector: null, resource: FILTERS }];
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: stored }));
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(stored);

    await update({ filters: FILTERS });

    expect(mocks.assertAddedSurveyInteractionSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.restoreHiddenSegmentSurveyIds).toHaveBeenCalledWith(
      FILTERS,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.checkForRecursiveSegmentFilter).toHaveBeenCalledWith(stored, SEGMENT_ID, WORKSPACE_ID);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { filters: stored },
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: stored, expectedIsPrivate: false },
      FILTER_TX
    );
  });

  test("holds the merged tree to the bounds, so restored ids can't push a filter past them", async () => {
    const surveyIds = Array.from({ length: 101 }, (_, index) => `clsv${String(index).padStart(20, "0")}`);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue([
      {
        id: "clfilter0000000000000001",
        connector: null,
        resource: {
          id: "clresource00000000000001",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
        },
      },
    ]);

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("answers 409 to a rename onto another segment's title", async () => {
    mocks.updateSegment.mockRejectedValue(new InvalidInputError(SEGMENT_TITLE_TAKEN_ERROR_MESSAGE));

    const response = await update({ title: "Taken" });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe(
      "A segment with this title already exists in this contact directory."
    );
  });

  test("lets a failed update through as a 500", async () => {
    mocks.updateSegment.mockRejectedValue(new DatabaseError("connection reset"));

    expect((await update({ title: "Renamed" })).status).toBe(500);
  });

  test("answers 422 with the reason for a filter that refers to the segment itself", async () => {
    mocks.checkForRecursiveSegmentFilter.mockRejectedValue(
      new InvalidInputError("Recursive segment filter is not allowed")
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Recursive segment filter is not allowed");
  });

  // ENG-6870: an edit only answers for the surveys it adds.
  test("checks only what an edit adds, nested segments included", async () => {
    mocks.assertAddedSegmentSurveyFiltersVisible.mockRejectedValue(
      new InvalidInputError(HIDDEN_FILTERS_MESSAGE)
    );

    const response = await update({ filters: EDITED_FILTERS });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.assertAddedSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      EDITED_FILTERS,
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  // ENG-6870: connecting a survey to an existing segment targets it with the stored tree.
  test("checks the whole stored tree when it connects a new survey, and not for one already connected", async () => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(
      new InvalidInputError(HIDDEN_FILTERS_MESSAGE)
    );

    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(422);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();

    mocks.assertSegmentSurveyFiltersVisible.mockClear();
    expect((await update({ surveys: [SURVEY_ID] })).status).toBe(200);
    expect(mocks.assertSegmentSurveyFiltersVisible).not.toHaveBeenCalled();
    // Re-sending a stored survey still ties the write to the filters read: the survey may have been
    // disconnected, and the filters changed, since.
    expect(mocks.updateSegment).toHaveBeenLastCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID] },
      { connectedSurveyIds: [SURVEY_ID], expectedFilters: FILTERS }
    );
  });

  test("ties a write that connects a survey to the stored filters it checked (ENG-7269)", async () => {
    expect((await update({ surveys: [SURVEY_ID, SURVEY_2_ID] })).status).toBe(200);
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { surveys: [SURVEY_ID, SURVEY_2_ID] },
      { connectedSurveyIds: [SURVEY_ID, SURVEY_2_ID], expectedFilters: FILTERS }
    );
  });

  test.each([
    ["no filters", { filters: [] }],
    ["more surveys than a segment may have", { surveys: Array(MAX_SEGMENT_SURVEYS + 1).fill(SURVEY_ID) }],
    ["a survey that isn't an id", { surveys: ["survey-1"] }],
    ["a title past the cap", { title: "a".repeat(SEGMENT_TITLE_MAX_LENGTH + 1) }],
    ["a title with a NUL character", { title: "Re\u0000named" }],
    ["a description with a NUL character", { description: "a\u0000b" }],
    ["an unknown key", { title: "Renamed", workspaceId: WORKSPACE_ID }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await update(body)).status).toBe(400);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });
});

describe("segment filter input limits", () => {
  const text = (length: number) => "a".repeat(length);
  /** One leaf, nested a level down so the walk's recursion is what reaches it. */
  const nested = (resource: Record<string, unknown>) => [
    {
      id: "clgroup00000000000000001",
      connector: null,
      resource: [{ id: "clfilter0000000000000002", connector: null, resource }],
    },
  ];
  const leaf = (overrides: Record<string, unknown>) => nested({ ...FILTERS[0].resource, ...overrides });
  const LEAF_PATH = "filters.0.resource.0.resource";

  const writes = [
    ["create", 201, (filters: unknown) => create(createBody({ filters }))],
    ["update", 200, (filters: unknown) => update({ filters })],
  ] as const;

  const invalidParams = async (response: Response) =>
    ((await response.json()) as { invalid_params?: { name: string }[] }).invalid_params?.map(
      ({ name }) => name
    );

  describe.each(writes)("%s", (_label, ok, write) => {
    test.each([
      ["value", 5000, 5001, (n: number) => leaf({ value: text(n) })],
      [
        "value.1",
        5000,
        5001,
        (n: number) => leaf({ qualifier: { operator: "isBetween" }, value: ["2026-01-01", text(n)] }),
      ],
      [
        "root.contactAttributeKey",
        255,
        256,
        (n: number) => leaf({ root: { type: "attribute", contactAttributeKey: text(n) } }),
      ],
      [
        "root.personIdentifier",
        255,
        256,
        (n: number) => leaf({ root: { type: "person", personIdentifier: text(n) } }),
      ],
      ["root.deviceType", 255, 256, (n: number) => leaf({ root: { type: "device", deviceType: text(n) } })],
      [
        "value",
        SEGMENT_FILTER_NUMBER_MAX,
        SEGMENT_FILTER_NUMBER_MAX * 10,
        (n: number) => leaf({ qualifier: { operator: "greaterThan" }, value: n }),
      ],
      [
        "value",
        -SEGMENT_FILTER_NUMBER_MAX,
        -SEGMENT_FILTER_NUMBER_MAX * 10,
        (n: number) => leaf({ qualifier: { operator: "lessThan" }, value: n }),
      ],
      [
        "value.amount",
        SEGMENT_RELATIVE_DATE_AMOUNT_MAX,
        SEGMENT_RELATIVE_DATE_AMOUNT_MAX + 1,
        (n: number) => leaf({ qualifier: { operator: "isOlderThan" }, value: { amount: n, unit: "days" } }),
      ],
      [
        "value.amount",
        1,
        1.5,
        (n: number) => leaf({ qualifier: { operator: "isNewerThan" }, value: { amount: n, unit: "days" } }),
      ],
    ])("takes %s at %d and answers 400 naming it at %d", async (field, accepted, refused, build) => {
      expect((await write(build(accepted))).status).toBe(ok);

      const response = await write(build(refused));
      expect(response.status).toBe(400);
      expect(await invalidParams(response)).toEqual([`${LEAF_PATH}.${field}`]);
    });

    test("answers 400 naming a segment filter whose segment isn't an id", async () => {
      const response = await write(
        leaf({
          root: { type: "segment", segmentId: "not an id" },
          qualifier: { operator: "userIsIn" },
          value: "x",
        })
      );
      expect(response.status).toBe(400);
      expect(await invalidParams(response)).toEqual([`${LEAF_PATH}.root.segmentId`]);
    });
  });
});

describe("GET /api/internal/segments/{segmentId} (ENG-7539)", () => {
  const read = (query = IN_WORKSPACE) =>
    GET(new NextRequest(`${BASE}/segments/${SEGMENT_ID}${query}`), segmentProps());

  test("answers only the surveys the caller may see, as the Segments page list does", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ surveys: [SURVEY_ID, SURVEY_2_ID] }));
    // SURVEY_2_ID is a Restricted survey of the caller's workspace they may not see.
    mocks.getVisibleFilterSurveyIds.mockResolvedValue(new Set([SURVEY_ID]));

    const response = await read();

    expect(response.status).toBe(200);
    expect((await response.json()).data.surveys).toEqual([SURVEY_ID]);
    expect(mocks.getVisibleFilterSurveyIds).toHaveBeenCalledWith([SURVEY_ID, SURVEY_2_ID], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: null,
      visibleSurveyWhere: visibleWhere,
    });
  });

  test("answers the segment as the edit modal opens it, read now and redacted for the caller", async () => {
    const lockedRule = [{ ...FILTERS[0], resource: { ...FILTERS[0].resource, value: "locked" } }];
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ title: "Renamed since the page loaded" }));
    mocks.redactSegmentsForViewer.mockImplementation((segments: Record<string, unknown>[]) =>
      Promise.resolve(segments.map((segment) => ({ ...segment, filters: lockedRule })))
    );

    const response = await read();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(
      serialized({ title: "Renamed since the page loaded", filters: lockedRule })
    );
    expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
    expect(mocks.redactSegmentsForViewer).toHaveBeenCalledWith(expect.any(Array), {
      workspaceId: WORKSPACE_ID,
      visibleSurveyWhere: visibleWhere,
    });
    expect(checkedActions()).toContainEqual(["workspace.read", { type: "workspace", id: WORKSPACE_ID }]);
  });

  test("answers the uniform 403 for a private segment of a survey the caller can't see (ENG-7556)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true }));
    mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);

    const response = await read();

    expect(response.status).toBe(403);
    expect(mocks.redactSegmentsForViewer).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a segment the workspace can't use", async () => {
    mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

    expect((await read()).status).toBe(403);
  });

  test("answers 400 without the workspace it is read from", async () => {
    expect((await read("")).status).toBe(400);
  });
});

describe("DELETE /api/internal/segments/{segmentId}", () => {
  test("deletes the segment and audits it with the segment as it was", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.deleteSegment).toHaveBeenCalledWith(SEGMENT_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        oldObject: storedSegment(),
      })
    );
  });

  test("answers 409 with the reason for a segment a survey still uses", async () => {
    mocks.deleteSegment.mockRejectedValue(
      new OperationNotAllowedError("Cannot delete a segment that is associated with a survey")
    );

    const response = await remove();

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("Cannot delete a segment that is associated with a survey");
  });
});

describe("POST /api/internal/segments/{segmentId}/copies", () => {
  test("refuses copying a tree that nests a private segment with 422 (ENG-7269)", async () => {
    mocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    const response = await copy();

    expect(response.status).toBe(422);
    expect(mocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      storedSegment().filters,
      [],
      WORKSPACE_ID,
      DIRECTORY_ID
    );
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  test("copies the segment onto the survey, audited on the segment copied with the copy", async () => {
    const response = await copy();

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual(
      serialized({ id: COPY_ID, title: "Copy of Power users (1)" })
    );
    expect(mocks.cloneSegment).toHaveBeenCalledWith(SEGMENT_ID, SURVEY_ID, WORKSPACE_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: storedSegment({ id: COPY_ID, title: "Copy of Power users (1)" }),
      })
    );
  });

  test("answers 400 for an unknown key", async () => {
    expect((await copy({ surveyId: SURVEY_ID, title: "x" })).status).toBe(400);
  });
});

describe("PUT /api/internal/surveys/{surveyId}/segment", () => {
  test("attaches the segment and answers it, audited as an update of the survey", async () => {
    const survey = { id: SURVEY_ID, segment: storedSegment() };
    mocks.loadNewSegmentInSurvey.mockResolvedValue(survey);

    const response = await attach();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ surveyId: SURVEY_ID, segment: serialized() });
    expect(mocks.loadNewSegmentInSurvey).toHaveBeenCalledWith(SURVEY_ID, SEGMENT_ID, memberActor);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "survey",
        targetId: SURVEY_ID,
        organizationId: ORG_ID,
        status: "success",
        newObject: survey,
      })
    );
  });

  test("answers the uniform 403 for a segment that is gone", async () => {
    mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));
    expect((await attach()).status).toBe(403);
    expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
  });

  test("answers 400 for a segment that isn't an id", async () => {
    expect((await attach({ segmentId: "segment-1" })).status).toBe(400);
  });
  // ENG-7798: the write re-checks the filters under its locks; a refusal there answers as the pre-check does.
  test("answers 422 when the filters, re-checked under the write's locks, read a survey the caller can't see", async () => {
    mocks.loadNewSegmentInSurvey.mockRejectedValue(
      new InvalidInputError("Segment filters reference a survey you don't have access to")
    );
    expect((await attach()).status).toBe(422);
  });

  test("answers 409 when the segment kept changing under the attach", async () => {
    mocks.loadNewSegmentInSurvey.mockRejectedValue(new SegmentSurveysChangedError());
    const response = await attach();
    expect(response.status).toBe(409);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
  });
});

describe("attaching or copying a segment onto a survey", () => {
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])(
    "%s answers a segment the survey's workspace can't use with the uniform 403, after authorizing the survey",
    async (_label, call) => {
      mocks.getSegmentInWorkspace.mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID));

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(mocks.can).toHaveBeenCalled();
      expect(mocks.getSegmentInWorkspace).toHaveBeenCalledWith(SEGMENT_ID, WORKSPACE_ID);
    }
  );

  test("checks a shared segment made in another workspace against the survey's workspace", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ workspaceId: OTHER_WORKSPACE_ID }));

    expect((await attach()).status).toBe(200);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID,
      undefined
    );
  });

  // ENG-6870: the survey's responses would show who the segment's filters match.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])("%s refuses a segment whose filters read a survey hidden from the caller", async (_label, call) => {
    mocks.assertSegmentSurveyFiltersVisible.mockRejectedValue(new InvalidInputError(HIDDEN_FILTERS_MESSAGE));

    const response = await call();

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(HIDDEN_FILTERS_MESSAGE);
    expect(mocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      FILTERS,
      WORKSPACE_ID,
      memberActor,
      SEGMENT_ID,
      undefined
    );
    expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  // ENG-7556: a private segment is its survey's targeting; attaching or copying it hands its filters over.
  test.each([
    ["PUT /surveys/{id}/segment", () => attach()],
    ["POST /segments/{id}/copies", () => copy()],
  ])(
    "%s answers another survey's private segment with the uniform 403 when that survey is hidden",
    async (_label, call) => {
      const privateSegment = storedSegment({ title: SURVEY_2_ID, isPrivate: true });
      mocks.getSegmentInWorkspace.mockResolvedValue(privateSegment);
      mocks.isPrivateSegmentOfHiddenSurvey.mockResolvedValue(true);

      const response = await call();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("You are not authorized to access this resource");
      expect(mocks.isPrivateSegmentOfHiddenSurvey).toHaveBeenCalledWith(
        privateSegment,
        memberActor,
        undefined
      );
      expect(mocks.loadNewSegmentInSurvey).not.toHaveBeenCalled();
      expect(mocks.cloneSegment).not.toHaveBeenCalled();
    }
  );
});

describe("POST /api/internal/surveys/{surveyId}/segment/resets", () => {
  test("resets the survey to its private segment, audited as an update of that segment", async () => {
    const response = await reset();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      surveyId: SURVEY_ID,
      segment: serialized({ title: SURVEY_ID, isPrivate: true, filters: [] }),
    });
    expect(mocks.resetSegmentInSurvey).toHaveBeenCalledWith(SURVEY_ID);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "segment",
        targetId: SEGMENT_ID,
        organizationId: ORG_ID,
        status: "success",
      })
    );
  });
});

describe("the segment editor's reads", () => {
  test("GET attribute values asks read access to the editor's workspace and the licence, without a write budget", async () => {
    const response = await attributeValues();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(["free", "pro"]);
    expect(checkedActions()).toEqual([["workspace.read", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(operationLimits()).toEqual([]);
    expect(mocks.getIsContactsEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getDistinctAttributeValues).toHaveBeenCalledWith(KEY_ID, DIRECTORY_ID);
  });

  test("GET segment-filter-surveys lists the surveys the caller can see", async () => {
    const response = await filterSurveys();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      surveys: [{ id: SURVEY_ID, name: "Onboarding", status: "inProgress", restricted: false }],
      otherWorkspaceSurveyIds: [],
    });
    expect(checkedActions()).toEqual([["workspace.read", { type: "workspace", id: WORKSPACE_ID }]]);
    expect(mocks.getSurveyRefsForWorkspace).toHaveBeenCalledWith(WORKSPACE_ID, visibleWhere);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, []);
  });

  test("GET segment-filter-surveys answers which named ids are surveys of another workspace", async () => {
    mocks.getOtherWorkspaceSurveyIds.mockResolvedValue([SURVEY_2_ID]);

    const response = await filterSurveys(`?surveyIds=${SURVEY_ID},${SURVEY_2_ID}`);

    expect((await response.json()).data.otherWorkspaceSurveyIds).toEqual([SURVEY_2_ID]);
    expect(mocks.getOtherWorkspaceSurveyIds).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID, SURVEY_2_ID]);
  });

  test.each([
    ["an id that isn't one", "?surveyIds=survey-1"],
    [
      "more ids than a filter holds",
      `?surveyIds=${Array.from({ length: MAX_SEGMENT_SURVEYS + 1 }, () => SURVEY_ID).join(",")}`,
    ],
  ])("GET segment-filter-surveys answers 400 for %s", async (_label, query) => {
    expect((await filterSurveys(query)).status).toBe(400);
    expect(mocks.getOtherWorkspaceSurveyIds).not.toHaveBeenCalled();
  });

  test.each([
    ["attribute values", attributeValues, mocks.getDistinctAttributeValues],
    ["segment-filter-surveys", filterSurveys, mocks.getSurveyRefsForWorkspace],
  ])(
    "GET %s answers the uniform 403 to a caller who can't read the workspace",
    async (_label, call, read) => {
      mocks.can.mockResolvedValue(false);

      expect((await call()).status).toBe(403);
      expect(mocks.getIsContactsEnabled).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    }
  );

  test("GET attribute values refuses without advanced targeting", async () => {
    mocks.getIsContactsEnabled.mockResolvedValue(false);

    const response = await attributeValues();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Advanced targeting is not allowed for this organization");
  });

  test("GET attribute values refuses a workspace with no contact directory, with the reason", async () => {
    mocks.getWorkspaceContactDirectory.mockResolvedValue(null);

    const response = await attributeValues();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("A contact directory needs to be set up for this workspace.");
    expect(mocks.getDistinctAttributeValues).not.toHaveBeenCalled();
  });

  test("GET attribute values answers 400 without the workspace the editor is open in", async () => {
    expect((await attributeValues("")).status).toBe(400);
    expect(mocks.getDistinctAttributeValues).not.toHaveBeenCalled();
  });
});

describe("Restricted surveys in segment filters (ENG-7539)", () => {
  const surveyRule = (surveyIds: string[], hidden: Record<string, number> = {}) => [
    {
      id: "clfilter0000000000000009",
      connector: null,
      resource: {
        id: "clresource00000000000009",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" }, ...hidden },
      },
    },
  ];

  test("PATCH answers 400 with the reason when the filters add a Restricted survey", async () => {
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await update({ filters: surveyRule([SURVEY_2_ID]) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(body.invalid_params).toEqual([{ name: "filters", reason: RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE }]);
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_2_ID]),
      FILTERS,
      { ownSurveyIds: [], workspaceIds: [WORKSPACE_ID], directoryId: DIRECTORY_ID }
    );
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("PATCH checks the filters as restored, after the edit's own checks (CodeRabbit 4928619113)", async () => {
    const restored = surveyRule([SURVEY_ID, SURVEY_2_ID]);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(restored);

    await update({ filters: surveyRule([SURVEY_2_ID]) });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      restored,
      FILTERS,
      expect.anything()
    );
    expect(mocks.restoreHiddenSegmentSurveyIds.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.assertNoAddedRestrictedSurveyReferences.mock.invocationCallOrder[0]
    );
  });

  test("PATCH on a survey's private segment lets it name its own survey", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ filters: surveyRule([SURVEY_ID]) });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_ID]),
      FILTERS,
      { ownSurveyIds: [SURVEY_ID], workspaceIds: [WORKSPACE_ID], directoryId: DIRECTORY_ID }
    );
  });

  test("PATCH that turns a survey's private segment shared drops its own-survey exemption (CodeRabbit 4928619025)", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ filters: surveyRule([SURVEY_ID]), isPrivate: false });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyRule([SURVEY_ID]),
      FILTERS,
      expect.objectContaining({ ownSurveyIds: [] })
    );
  });

  test("PATCH that turns a private segment shared checks its whole stored tree, filters unchanged", async () => {
    const stored = surveyRule([SURVEY_ID]);
    mocks.getSegmentInWorkspace.mockResolvedValue(
      storedSegment({ isPrivate: true, title: SURVEY_ID, filters: stored })
    );
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    // "Save as new segment" sends the filters back as read, with a title and `isPrivate: false`.
    const response = await update({ title: "Saved", isPrivate: false, filters: stored });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    // Every reference of a shared segment is new: the stored tree, against none, with no own survey.
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(stored, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("PATCH that turns a private segment shared is written only while its checked filters are stored", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    expect((await update({ title: "Saved", isPrivate: false })).status).toBe(200);

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(FILTERS, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Saved", isPrivate: false },
      expect.objectContaining({ expectedFilters: FILTERS })
    );
  });

  test("PATCH changing a private segment's filters lands only while it is still private", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    expect((await update({ filters: surveyRule([SURVEY_ID]) })).status).toBe(200);

    // Its Restricted check exempted its own survey because it is private: a concurrent "Save as new
    // segment" that shares it must make this write miss (409), not store the reference on a shared segment.
    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      expect.anything(),
      expect.objectContaining({ expectedFilters: FILTERS, expectedIsPrivate: true }),
      FILTER_TX
    );
  });

  test("PATCH that leaves the filters alone isn't guarded on privacy", async () => {
    await update({ title: "Renamed" });

    expect(mocks.updateSegment).toHaveBeenCalledWith(
      SEGMENT_ID,
      { title: "Renamed" },
      expect.not.objectContaining({ expectedIsPrivate: expect.anything() })
    );
  });

  test("PATCH that keeps a segment private doesn't check its whole tree", async () => {
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ isPrivate: true, title: SURVEY_ID }));

    await update({ title: SURVEY_ID, isPrivate: true });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("PATCH that leaves the filters alone doesn't run the Restricted check", async () => {
    await update({ title: "Renamed" });

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("PATCH answers 400 when a locked rule's operator, scope or time window changed", async () => {
    const message = lockedSegmentRuleChangedMessage(["clfilter0000000000000009"]);
    mocks.restoreHiddenSegmentSurveyIds.mockRejectedValue(new SegmentRuleRefusedError(message));

    const response = await update({ filters: surveyRule([], { hiddenSurveyCount: 1 }) });

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(message);
    expect(mocks.updateSegment).not.toHaveBeenCalled();
  });

  test("POST answers 400 when the filters name a Restricted survey", async () => {
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await create(createBody({ filters: surveyRule([SURVEY_2_ID]) }));

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("POST of a shared segment naming a survey id exempts no survey", async () => {
    await create(createBody({ surveyId: SURVEY_ID, filters: surveyRule([SURVEY_ID]) }));

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(surveyRule([SURVEY_ID]), [], {
      ownSurveyIds: [],
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
  });

  test("POST of a survey's private segment lets it name its own survey", async () => {
    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(response.status).toBe(201);
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(surveyRule([SURVEY_ID]), [], {
      ownSurveyIds: [SURVEY_ID],
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
  });

  test("POST upserting a survey's stored private segment restores the surveys the caller can't see (B7)", async () => {
    const stored = surveyRule([SURVEY_ID, SURVEY_2_ID]);
    mocks.getPrivateSegmentFilters.mockResolvedValue(stored);
    mocks.restoreHiddenSegmentSurveyIds.mockResolvedValue(stored);
    const sent = surveyRule([SURVEY_ID]);

    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: sent })
    );

    expect(response.status).toBe(201);
    expect(mocks.restoreHiddenSegmentSurveyIds).toHaveBeenCalledWith(
      sent,
      stored,
      WORKSPACE_ID,
      visibleWhere
    );
    expect(mocks.createSegment).toHaveBeenCalledWith(
      expect.objectContaining({ filters: stored }),
      expect.objectContaining({ expectedFilters: stored })
    );
  });

  test("POST upserting a survey's stored private segment refuses a changed locked rule as PATCH does (B7)", async () => {
    mocks.getPrivateSegmentFilters.mockResolvedValue(surveyRule([SURVEY_2_ID]));
    const message = lockedSegmentRuleChangedMessage(["clfilter0000000000000009"]);
    mocks.restoreHiddenSegmentSurveyIds.mockRejectedValue(new SegmentRuleRefusedError(message));

    const response = await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).detail).toBe(message);
    expect(mocks.createSegment).not.toHaveBeenCalled();
  });

  test("POST of a new private segment has no stored rule to restore", async () => {
    await create(
      createBody({ isPrivate: true, surveyId: SURVEY_ID, title: SURVEY_ID, filters: surveyRule([SURVEY_ID]) })
    );

    expect(mocks.restoreHiddenSegmentSurveyIds).not.toHaveBeenCalled();
  });

  test("a copy may name no Restricted survey", async () => {
    const stored = surveyRule([SURVEY_2_ID]);
    mocks.getSegmentInWorkspace.mockResolvedValue(storedSegment({ filters: stored }));
    mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    const response = await copy();

    expect(response.status).toBe(400);
    // Every reference of the copy is new: the source's whole tree is checked against none stored.
    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(stored, [], {
      workspaceIds: [WORKSPACE_ID],
      directoryId: DIRECTORY_ID,
    });
    expect(mocks.cloneSegment).not.toHaveBeenCalled();
  });

  test.each([
    ["POST /segments", () => create(createBody()), 201, false],
    ["PATCH /segments/{id}", () => update({ title: "Renamed" }), 200, false],
    ["POST /segments/{id}/copies", () => copy(), 201, false],
    ["PUT /surveys/{id}/segment", () => attach(), 200, true],
    ["POST /surveys/{id}/segment/resets", () => reset(), 200, true],
  ])(
    "%s answers the segment with the surveys the caller can't see redacted",
    async (_label, call, status, onSurvey) => {
      const redactedFilters = surveyRule([], { hiddenSurveyCount: 1 });
      mocks.redactSegmentsForViewer.mockImplementation((segments: Record<string, unknown>[]) =>
        Promise.resolve(segments.map((segment) => ({ ...segment, filters: redactedFilters })))
      );

      const response = await call();

      expect(response.status).toBe(status);
      const { data } = await response.json();
      expect(onSurvey ? data.segment.filters : data.filters).toEqual(redactedFilters);
      expect(mocks.redactSegmentsForViewer).toHaveBeenCalledWith(expect.any(Array), {
        workspaceId: WORKSPACE_ID,
        visibleSurveyWhere: visibleWhere,
      });
    }
  );

  test("the survey picker flags Restricted surveys", async () => {
    mocks.getSurveyRefsForWorkspace.mockResolvedValue([
      { id: SURVEY_ID, name: "Onboarding", status: "inProgress", visibility: "workspace" },
      { id: SURVEY_2_ID, name: "Payroll", status: "inProgress", visibility: "restricted" },
    ]);

    const response = await filterSurveys();

    expect((await response.json()).data.surveys).toEqual([
      { id: SURVEY_ID, name: "Onboarding", status: "inProgress", restricted: false },
      { id: SURVEY_2_ID, name: "Payroll", status: "inProgress", restricted: true },
    ]);
  });
});
