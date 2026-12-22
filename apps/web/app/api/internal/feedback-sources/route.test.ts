import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError, InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import { INTEGRATION_MAPPING_TEXT_MAX_LENGTH } from "@/app/api/internal/integrations/schemas";
import { IDENTIFIER_MAX_LENGTH, PICKED_ITEMS_MAX } from "@/app/api/internal/lib/limits";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { importHistoricalResponses } from "@/lib/feedback-source/import";
import { SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE } from "@/lib/survey/visibility/outbound";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST as IMPORT } from "./[feedbackSourceId]/imports/route";
import { DELETE, PATCH } from "./[feedbackSourceId]/route";
import { POST as CREATE } from "./route";
import { FEEDBACK_SOURCE_FIELD_ID_MAX_LENGTH } from "./schemas";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  findDataset: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
  getFeedbackSourceScope: vi.fn(),
  getFeedbackSourceWithMappingsById: vi.fn(),
  createFeedbackSourceWithMappings: vi.fn(),
  updateFeedbackSourceWithMappings: vi.fn(),
  deleteFeedbackSource: vi.fn(),
  resolveFormbricksMappingsInput: vi.fn(),
  enqueueImport: vi.fn(),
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

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
const DATASET_ID = "cldata1111111111111111111";
const SOURCE_ID = "clsrc11111111111111111111";
const SURVEY_ID = "clsurv1111111111111111111";

const actor = { type: "user", id: USER_ID };
const scope = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE_ID,
  feedbackDirectoryId: DATASET_ID,
  type: "formbricks_survey",
  formbricksMappings: [{ surveyId: SURVEY_ID }],
  ...overrides,
});
const MAPPINGS = { type: "formbricks", mappings: [] };

type TOptions = { headers?: Record<string, string> };
const send = (method: string, url: string, body?: unknown, { headers }: TOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      // A test that names its own headers sends only those, so it can drop the same-origin one.
      ...(headers ?? SAME_ORIGIN_HEADERS),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const base = "http://localhost/api/internal/feedback-sources";
const sourceProps = (id = SOURCE_ID) => ({ params: Promise.resolve({ feedbackSourceId: id }) }) as never;

const formbricksSource = {
  source: { name: "Onboarding", type: "formbricks_survey", feedbackDirectoryId: DATASET_ID },
  formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"] }],
};
const create = (body: unknown = formbricksSource, options?: TOptions) =>
  CREATE(send("POST", `${base}?workspaceId=${WORKSPACE_ID}`, body, options), {
    params: Promise.resolve({}),
  });
const update = (body: unknown, id = SOURCE_ID) =>
  PATCH(send("PATCH", `${base}/${id}`, body), sourceProps(id));
const remove = (id = SOURCE_ID, options?: TOptions) =>
  DELETE(send("DELETE", `${base}/${id}`, undefined, options), sourceProps(id));
const importSource = (elementIds: string[]) => ({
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
const runImport = () =>
  IMPORT(send("POST", `${base}/${SOURCE_ID}/imports`, { surveyId: SURVEY_ID }), sourceProps());

const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
const withoutRequestId = async (response: Response) => {
  const { requestId: _requestId, ...rest } = await response.json();
  return rest;
};
/** Refuse exactly one authorization action. */
const refuse = (refused: string) =>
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

describe("POST /api/internal/feedback-sources", () => {
  test("adds a Formbricks source, credited to the caller, and answers 201 with its id", async () => {
    const response = await create();

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({ id: SOURCE_ID });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.write", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "feedbackDirectoryAssignment.write", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: DATASET_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(mocks.resolveFormbricksMappingsInput).toHaveBeenCalledWith(
      formbricksSource.formbricksMappings,
      WORKSPACE_ID
    );
    expect(mocks.createFeedbackSourceWithMappings).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { ...formbricksSource.source, createdBy: USER_ID },
      MAPPINGS
    );
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.feedbackSourceMutation,
      USER_ID
    );
    expect(lastAudit()).toMatchObject({
      action: "created",
      targetType: "feedbackSource",
      status: "success",
      organizationId: ORG_ID,
      targetId: SOURCE_ID,
    });
  });

  test("refuses a CSV mapping that leaves a required field unmapped with 422", async () => {
    const response = await create({
      source: { name: "Import", type: "csv", feedbackDirectoryId: DATASET_ID },
      fieldMappings: [{ sourceFieldId: "comment", targetFieldId: "value_text" }],
    });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toMatch(/CSV mapping is incomplete/);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("answers another organization's dataset with the same 403 as a dataset that does not exist", async () => {
    mocks.findDataset.mockResolvedValue({ organizationId: "clorg22222222222222222222", workspaces: [] });
    const foreign = await create();
    mocks.findDataset.mockResolvedValue(null);
    const missing = await create();

    expect(foreign.status).toBe(403);
    expect(await withoutRequestId(foreign)).toEqual(await withoutRequestId(missing));
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a dataset not assigned to the workspace with 422 and the code the page translates", async () => {
    mocks.findDataset.mockResolvedValue({ organizationId: ORG_ID, workspaces: [] });
    const response = await create();

    expect(response.status).toBe(422);
    expect((await response.json()).details).toEqual({
      reason: "FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE",
    });
  });

  test("refuses a caller without access to the dataset in this workspace", async () => {
    refuse("feedbackDirectoryAssignment.write");
    expect((await create()).status).toBe(403);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a caller without write access to the workspace, before reading the dataset", async () => {
    refuse("workspace.write");
    expect((await create()).status).toBe(403);
    expect(mocks.findDataset).not.toHaveBeenCalled();
  });

  test("answers a taken name with 409", async () => {
    mocks.createFeedbackSourceWithMappings.mockRejectedValue(
      new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE")
    );
    const response = await create();

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "FEEDBACK_SOURCE_NAME_DUPLICATE" });
  });

  test("refuses a survey restricted to some members with 403 survey_not_workspace_visible", async () => {
    mocks.resolveFormbricksMappingsInput.mockRejectedValue(
      new OperationNotAllowedError(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE)
    );
    const response = await create();
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe("survey_not_workspace_visible");
    expect(body.detail).toBe(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE);
  });

  test.each([
    ["a Formbricks source without survey mappings", { source: formbricksSource.source }],
    ["a CSV source without field mappings", { source: { ...formbricksSource.source, type: "csv" } }],
    [
      "a creator in the body",
      { ...formbricksSource, source: { ...formbricksSource.source, createdBy: USER_ID } },
    ],
    [
      "a mapping with no questions",
      { ...formbricksSource, formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: [] }] },
    ],
    [
      "an unknown key in a survey mapping",
      { ...formbricksSource, formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"], extra: 1 }] },
    ],
    [
      "an unknown key in a field mapping",
      {
        source: { ...formbricksSource.source, type: "csv" },
        fieldMappings: [{ sourceFieldId: "comment", targetFieldId: "value_text", extra: 1 }],
      },
    ],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await create(formbricksSource, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403
    );
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/internal/feedback-sources/{feedbackSourceId}", () => {
  test("authorizes against the workspace the source lives in, and keeps the surveys it already maps", async () => {
    mocks.getFeedbackSourceScope.mockResolvedValue(scope({ workspaceId: OTHER_WORKSPACE_ID }));
    const response = await update({
      source: { name: "Renamed" },
      formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1", "q2"] }],
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: SOURCE_ID });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.write", {
      type: "workspace",
      id: OTHER_WORKSPACE_ID,
    });
    expect(mocks.resolveFormbricksMappingsInput).toHaveBeenCalledWith(
      [{ surveyId: SURVEY_ID, elementIds: ["q1", "q2"] }],
      OTHER_WORKSPACE_ID,
      [SURVEY_ID]
    );
    expect(mocks.updateFeedbackSourceWithMappings).toHaveBeenCalledWith(
      SOURCE_ID,
      OTHER_WORKSPACE_ID,
      { name: "Renamed" },
      MAPPINGS
    );
    expect(lastAudit()).toMatchObject({
      status: "success",
      targetId: SOURCE_ID,
      oldObject: scope({ workspaceId: OTHER_WORKSPACE_ID }),
    });
  });

  test("pauses a source", async () => {
    expect((await update({ source: { status: "paused" } })).status).toBe(200);
    expect(mocks.updateFeedbackSourceWithMappings).toHaveBeenCalledWith(
      SOURCE_ID,
      WORKSPACE_ID,
      { status: "paused" },
      undefined
    );
  });

  test("answers a missing source with the same 403 as one in a workspace the caller can't write", async () => {
    mocks.getFeedbackSourceScope.mockResolvedValue(null);
    const missing = await update({ source: { name: "x" } });
    mocks.getFeedbackSourceScope.mockResolvedValue(scope({ workspaceId: OTHER_WORKSPACE_ID }));
    refuse("workspace.write");
    const unreachable = await update({ source: { name: "x" } });

    expect(missing.status).toBe(403);
    expect(await withoutRequestId(missing)).toEqual(await withoutRequestId(unreachable));
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure", targetId: SOURCE_ID });
  });

  test("answers 400 for a sync timestamp, which is the sync's to write", async () => {
    expect((await update({ source: { lastSyncAt: null } })).status).toBe(400);
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test.each([
    ["a survey mapping", { formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"], extra: 1 }] }],
    ["a field mapping", { fieldMappings: [{ sourceFieldId: "a", targetFieldId: "value_text", extra: 1 }] }],
  ])("answers 400 for an unknown key in %s", async (_label, body) => {
    expect((await update(body)).status).toBe(400);
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });
});

describe("feedback source input limits", () => {
  const text = (length: number) => "a".repeat(length);
  const surveyMapping = (elementIds: string[]) => ({ surveyId: SURVEY_ID, elementIds });
  const fieldMapping = (overrides: Record<string, unknown> = {}) => ({
    sourceFieldId: "comment",
    targetFieldId: "value_text",
    ...overrides,
  });

  const expectCap = async (
    send: (body: unknown) => Promise<Response>,
    accepted: number,
    field: string,
    max: number,
    build: (n: number) => unknown
  ) => {
    expect((await send(build(max))).status).toBe(accepted);
    const response = await send(build(max + 1));
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: field })]);
  };

  test("a new source's name: 255 characters", async () => {
    await expectCap(create, 201, "source.name", 255, (n) => ({
      ...formbricksSource,
      source: { ...formbricksSource.source, name: text(n) },
    }));
  });

  test.each([
    ["source.name", 255, (n: number) => ({ source: { name: text(n) } })],
    [
      "formbricksMappings",
      PICKED_ITEMS_MAX,
      (n: number) => ({ formbricksMappings: Array.from({ length: n }, () => surveyMapping(["q1"])) }),
    ],
    [
      "formbricksMappings.0.elementIds",
      V3_REQUEST_ARRAY_MAX_ITEMS,
      (n: number) => ({ formbricksMappings: [surveyMapping(Array.from({ length: n }, (_, i) => `q${i}`))] }),
    ],
    [
      "formbricksMappings.0.elementIds.0",
      IDENTIFIER_MAX_LENGTH,
      (n: number) => ({ formbricksMappings: [surveyMapping([text(n)])] }),
    ],
    [
      "fieldMappings",
      PICKED_ITEMS_MAX,
      (n: number) => ({ fieldMappings: Array.from({ length: n }, () => fieldMapping()) }),
    ],
    [
      "fieldMappings.0.sourceFieldId",
      FEEDBACK_SOURCE_FIELD_ID_MAX_LENGTH,
      (n: number) => ({ fieldMappings: [fieldMapping({ sourceFieldId: text(n) })] }),
    ],
    [
      "fieldMappings.0.staticValue",
      INTEGRATION_MAPPING_TEXT_MAX_LENGTH,
      (n: number) => ({ fieldMappings: [fieldMapping({ staticValue: text(n) })] }),
    ],
  ])("an update's %s: takes %i, answers 400 naming it one past", async (field, max, build) => {
    await expectCap(update, 200, field, max, build);
  });
});

describe("DELETE /api/internal/feedback-sources/{feedbackSourceId}", () => {
  test("removes the source with a 204 and audits what was removed", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.deleteFeedbackSource).toHaveBeenCalledWith(SOURCE_ID, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "feedbackSource",
      status: "success",
      oldObject: { id: SOURCE_ID },
    });
  });

  test("refuses a caller without access to the source's dataset, and deletes nothing", async () => {
    refuse("feedbackDirectoryAssignment.write");
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteFeedbackSource).not.toHaveBeenCalled();
  });

  test("refuses a request with neither Sec-Fetch-Site nor Origin (CSRF, fail-safe)", async () => {
    expect((await remove(SOURCE_ID, { headers: {} })).status).toBe(403);
    expect(mocks.deleteFeedbackSource).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/feedback-sources/{feedbackSourceId}/imports", () => {
  test("queues and audits the authorized import", async () => {
    const response = await runImport();

    expect(response.status).toBe(202);
    expect((await response.json()).data).toEqual({ jobId: "42" });
    expect(mocks.enqueueImport).toHaveBeenCalledWith({
      configRevision: expect.stringMatching(/^[0-9a-f]{64}$/),
      feedbackSourceId: SOURCE_ID,
      surveyId: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(importHistoricalResponses).not.toHaveBeenCalled();
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.historicalResponseImport,
      USER_ID
    );
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "survey.response_read", {
      type: "survey",
      id: SURVEY_ID,
    });
    expect(mocks.assertVisible).toHaveBeenCalledWith([SURVEY_ID]);
    expect(lastAudit()).toMatchObject({ status: "success", newObject: { jobId: "42" } });
  });

  test("re-imports newly mapped questions but deduplicates equivalent mappings", async () => {
    const revisionFor = async (elementIds: string[]) => {
      mocks.getFeedbackSourceWithMappingsById.mockResolvedValue(importSource(elementIds));
      expect((await runImport()).status).toBe(202);
      return mocks.enqueueImport.mock.lastCall?.[0].configRevision;
    };

    const original = await revisionFor(["q1"]);
    const expanded = await revisionFor(["q1", "q2"]);
    expect(expanded).not.toBe(original);
    expect(await revisionFor(["q2", "q1"])).toBe(expanded);
  });

  test("refuses a survey in another workspace", async () => {
    mocks.getSurvey.mockResolvedValue({ id: SURVEY_ID, workspaceId: OTHER_WORKSPACE_ID });
    expect((await runImport()).status).toBe(403);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("requires response read access", async () => {
    refuse("survey.response_read");
    expect((await runImport()).status).toBe(403);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("refuses a restricted survey (ENG-3283)", async () => {
    mocks.assertVisible.mockRejectedValue(new OperationNotAllowedError(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE));
    const response = await runImport();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("survey_not_workspace_visible");
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("refuses a CSV source", async () => {
    mocks.getFeedbackSourceWithMappingsById.mockResolvedValue({ id: SOURCE_ID, type: "csv" });
    expect((await runImport()).status).toBe(422);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });
});

const sourceWrites = [
  ["create", () => create()],
  ["update", () => update({ source: { name: "Renamed" } })],
  ["delete", () => remove()],
] as const;

describe("every source route", () => {
  const routes = [...sourceWrites, ["import", runImport]] as const;
  const writes = [
    mocks.createFeedbackSourceWithMappings,
    mocks.updateFeedbackSourceWithMappings,
    mocks.deleteFeedbackSource,
    mocks.enqueueImport,
  ];

  // ENG-3683: a lapsed licence leaves the datasets behind, so the dataset checks alone don't stop this.
  test.each(routes)(
    "%s refuses an organization without the Unify licence, before spending budget or writing",
    async (_name, send) => {
      mocks.isUnifyEnabled.mockResolvedValue(false);

      const response = await send();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toMatch(/^Unify Feedback is not enabled for this organization/);
      expect(mocks.isUnifyEnabled).toHaveBeenCalledWith(ORG_ID);
      // The route wrapper's own `api:internal` budget is spent before any handler; these are the sources'.
      for (const budget of [
        rateLimitConfigs.actions.feedbackSourceMutation,
        rateLimitConfigs.actions.historicalResponseImport,
      ]) {
        expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(budget, USER_ID);
      }
      for (const write of writes) expect(write).not.toHaveBeenCalled();
    }
  );

  test.each(routes)(
    "%s checks the licence only after the caller is authorized, so it reveals nothing to outsiders",
    async (_name, send) => {
      refuse("workspace.write");

      expect((await send()).status).toBe(403);
      expect(mocks.isUnifyEnabled).not.toHaveBeenCalled();
    }
  );
});

describe("every source write", () => {
  test.each(sourceWrites)(
    "%s spends the per-user source budget and records the source and organization",
    async (_name, send) => {
      expect((await send()).ok).toBe(true);
      expect(mocks.applyRateLimit).toHaveBeenCalledWith(
        rateLimitConfigs.actions.feedbackSourceMutation,
        USER_ID
      );
      expect(lastAudit()).toMatchObject({ status: "success", organizationId: ORG_ID, targetId: SOURCE_ID });
    }
  );
});
