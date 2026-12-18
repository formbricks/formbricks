import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import { IDENTIFIER_MAX_LENGTH } from "@/app/api/internal/lib/limits";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { DELETE, GET as RETRIEVE } from "./[recordId]/route";
import { POST as BATCH_DELETE } from "./batch-delete/route";
import { POST as LOOKUP_CONTACTS } from "./contact-lookups/route";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  getSession: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  resolveWorkspace: vi.fn(),
  isEnabled: vi.fn(),
  getDatasets: vi.fn(),
  retrieveFeedbackRecord: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
  batchDeleteFeedbackRecords: vi.fn(),
  getContactIdsByUserIds: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsFeedbackDirectoriesEnabled: mocks.isEnabled }));
vi.mock("@/modules/ee/feedback-directory/lib/feedback-directory", () => ({
  getFeedbackDirectoriesByWorkspaceId: mocks.getDatasets,
}));
vi.mock("@/modules/hub/service", () => ({
  retrieveFeedbackRecord: mocks.retrieveFeedbackRecord,
  deleteFeedbackRecord: mocks.deleteFeedbackRecord,
  batchDeleteFeedbackRecords: mocks.batchDeleteFeedbackRecords,
}));
vi.mock("@/modules/ee/unify-feedback/lib/contacts", () => ({
  getContactIdsByUserIds: mocks.getContactIdsByUserIds,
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
const DATASET_ID = "cldata1111111111111111111";
const OTHER_DATASET_ID = "cldata2222222222222222222";
const RECORD_ID = "0b6d1b8a-4f3e-4c1a-9c7e-2d5f8a9b1c3d";
const SECOND_RECORD_ID = "0197f5c8-9d3a-7b2e-8f41-2c6ad0e4b915";

const actor = { type: "user", id: USER_ID };
const record = (overrides: Record<string, unknown> = {}) => ({
  id: RECORD_ID,
  tenant_id: DATASET_ID,
  submission_id: "sub-1",
  source_type: "formbricks",
  source_id: "src-1",
  field_id: "q1",
  field_type: "text",
  value_text: "The checkout keeps timing out",
  collected_at: "2026-10-01T10:00:00.000Z",
  taxonomy: { status: "unclassified", run_id: "run-1", path: [] },
  ...overrides,
});
const NOT_CONFIGURED = { ...NO_CONFIG_ERROR };

type TOptions = { headers?: Record<string, string> };
const send = (method: string, url: string, body?: unknown, { headers }: TOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(headers ?? SAME_ORIGIN_HEADERS),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const base = "http://localhost/api/internal/feedback-records";
const noParams = { params: Promise.resolve({}) } as never;
const recordProps = { params: Promise.resolve({ recordId: RECORD_ID }) } as never;

const retrieve = () => RETRIEVE(send("GET", `${base}/${RECORD_ID}?workspaceId=${WORKSPACE_ID}`), recordProps);
const remove = (options?: TOptions) =>
  DELETE(send("DELETE", `${base}/${RECORD_ID}?workspaceId=${WORKSPACE_ID}`, undefined, options), recordProps);
const lookupContacts = (userIds: string[]) =>
  LOOKUP_CONTACTS(send("POST", `${base}/contact-lookups?workspaceId=${WORKSPACE_ID}`, { userIds }), noParams);
const batchDelete = (body: unknown, options?: TOptions) =>
  BATCH_DELETE(send("POST", `${base}/batch-delete?workspaceId=${WORKSPACE_ID}`, body, options), noParams);
const batchIds = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `0197f5c8-9d3a-7b2e-8f41-${index.toString(16).padStart(12, "0")}`
  );

const refuse = (refused: string) =>
  mocks.assertCan.mockImplementation(async (_actor: unknown, action: string) => {
    if (action === refused) throw new AuthorizationError("Not authorized");
  });
const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
const withoutRequestId = async (response: Response) => {
  const { requestId: _requestId, ...rest } = await response.json();
  return rest;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.resolveWorkspace.mockImplementation(async (workspaceId: string) => ({
    workspaceId,
    organizationId: ORG_ID,
  }));
  mocks.isEnabled.mockResolvedValue(true);
  mocks.getDatasets.mockResolvedValue([{ id: DATASET_ID, name: "Support" }]);
  mocks.retrieveFeedbackRecord.mockResolvedValue({ data: record(), error: null });
  mocks.deleteFeedbackRecord.mockResolvedValue({ data: { id: RECORD_ID }, error: null });
  mocks.batchDeleteFeedbackRecords.mockResolvedValue({
    data: { deletedCount: 0, deletedIds: [], notDeletedIds: [] },
    error: null,
  });
  mocks.getContactIdsByUserIds.mockResolvedValue({ "user-a": "clcont1111111111111111111" });
  mocks.applyRateLimit.mockResolvedValue(undefined);
});

describe("GET /api/internal/feedback-records/{recordId}", () => {
  test("returns the record and its taxonomy placement after workspace and dataset authorization", async () => {
    const response = await retrieve();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ record: record(), taxonomy: record().taxonomy });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.read", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "feedbackDirectoryAssignment.read", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: DATASET_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test("treats a missing taxonomy from an older Hub as unavailable, not as a failure", async () => {
    mocks.retrieveFeedbackRecord.mockResolvedValue({ data: record({ taxonomy: undefined }), error: null });
    const response = await retrieve();

    expect(response.status).toBe(200);
    expect((await response.json()).data.taxonomy).toBeNull();
  });

  test("answers a record in another workspace's dataset with the same 403 as one that does not exist", async () => {
    mocks.retrieveFeedbackRecord.mockResolvedValue({
      data: record({ tenant_id: OTHER_DATASET_ID }),
      error: null,
    });
    const foreign = await retrieve();
    mocks.retrieveFeedbackRecord.mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found" },
    });
    const missing = await retrieve();

    expect(foreign.status).toBe(403);
    expect(await withoutRequestId(foreign)).toEqual(await withoutRequestId(missing));
  });

  test("answers 502 or 503 when the Hub can't answer, rather than a 403 that blames the record", async () => {
    mocks.retrieveFeedbackRecord.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } });
    const failed = await retrieve();
    mocks.retrieveFeedbackRecord.mockResolvedValue({ data: null, error: NOT_CONFIGURED });
    const unconfigured = await retrieve();

    expect(failed.status).toBe(502);
    expect((await failed.json()).detail).toBe("The feedback records could not be loaded.");
    expect(unconfigured.status).toBe(503);
  });

  // Only "not found" is about the record's existence. Any other Hub answer goes through the shared Hub
  // mapping rather than being read as a 403 about the record.
  test.each([
    [
      "a malformed id, relaying the Hub's field-level reason",
      { status: 400, message: "bad", problemDetail: "id must be a UUID" },
      400,
    ],
    ["the Hub refusing our own credentials", { status: 403, message: "forbidden" }, 502],
    ["the Hub rate limiting", { status: 429, message: "slow down" }, 429],
  ])("maps %s", async (_label, error, status) => {
    mocks.retrieveFeedbackRecord.mockResolvedValue({ data: null, error });
    const response = await retrieve();

    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain("forbidden");
  });

  test("refuses a caller without access to the record's dataset in this workspace", async () => {
    refuse("feedbackDirectoryAssignment.read");
    expect((await retrieve()).status).toBe(403);
  });

  test("refuses an organization without the feedback directories entitlement", async () => {
    mocks.isEnabled.mockResolvedValue(false);
    expect((await retrieve()).status).toBe(403);
    expect(mocks.retrieveFeedbackRecord).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/internal/feedback-records/{recordId}", () => {
  test("deletes on its own budget and audits the record's identity, never its feedback text", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.feedbackRecordDeletion,
      USER_ID
    );
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
    expect(mocks.deleteFeedbackRecord).toHaveBeenCalledWith(RECORD_ID);
    const audit = lastAudit();
    expect(audit).toMatchObject({
      action: "deleted",
      targetType: "feedbackRecord",
      status: "success",
      organizationId: ORG_ID,
      targetId: RECORD_ID,
      oldObject: { id: RECORD_ID, tenant_id: DATASET_ID, field_type: "text" },
    });
    expect(JSON.stringify(audit)).not.toContain("checkout keeps timing out");
  });

  test("refuses a workspace member who isn't an organization owner or manager (ENG-1770)", async () => {
    refuse("organization.manage");
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteFeedbackRecord).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure", targetId: RECORD_ID });
  });

  test("refuses a record outside the workspace's datasets", async () => {
    mocks.retrieveFeedbackRecord.mockResolvedValue({
      data: record({ tenant_id: OTHER_DATASET_ID }),
      error: null,
    });
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteFeedbackRecord).not.toHaveBeenCalled();
  });

  test("answers 502 when the Hub refuses the delete, saying it was the delete that failed", async () => {
    mocks.deleteFeedbackRecord.mockResolvedValue({ data: null, error: { status: 500, message: "boom" } });
    const response = await remove();

    expect(response.status).toBe(502);
    expect((await response.json()).detail).toBe("The feedback records could not be deleted.");
  });

  // The record was just shown reachable from the workspace, so a 404 now (deleted meanwhile) leaks nothing.
  test("answers 404 when the record is gone by the time the Hub deletes it", async () => {
    mocks.deleteFeedbackRecord.mockResolvedValue({ data: null, error: { status: 404, message: "gone" } });
    expect((await remove()).status).toBe(404);
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await remove({ headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect(mocks.deleteFeedbackRecord).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/feedback-records/batch-delete", () => {
  test("deletes in the workspace's dataset once, on the shared deletion budget, and audits only ids", async () => {
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [SECOND_RECORD_ID] },
      error: null,
    });

    const response = await batchDelete({ ids: [RECORD_ID, SECOND_RECORD_ID] });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [SECOND_RECORD_ID] },
    });
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledWith(DATASET_ID, [RECORD_ID, SECOND_RECORD_ID]);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.feedbackRecordDeletion,
      USER_ID
    );
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "feedbackDirectoryAssignment.read", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: DATASET_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "feedbackRecord",
      status: "success",
      organizationId: ORG_ID,
      oldObject: {
        workspaceId: WORKSPACE_ID,
        requested: 2,
        deleted: 1,
        deletedIds: [RECORD_ID],
      },
    });
  });

  test("fans out across every assigned dataset and merges deleted ids in request order", async () => {
    mocks.getDatasets.mockResolvedValue([
      { id: DATASET_ID, name: "Support" },
      { id: OTHER_DATASET_ID, name: "Sales" },
    ]);
    mocks.batchDeleteFeedbackRecords.mockImplementation(async (tenantId: string) =>
      tenantId === DATASET_ID
        ? {
            data: { deletedCount: 1, deletedIds: [SECOND_RECORD_ID], notDeletedIds: [RECORD_ID] },
            error: null,
          }
        : {
            data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [SECOND_RECORD_ID] },
            error: null,
          }
    );

    const response = await batchDelete({ ids: [RECORD_ID, SECOND_RECORD_ID] });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: {
        deletedCount: 2,
        deletedIds: [RECORD_ID, SECOND_RECORD_ID],
        notDeletedIds: [],
      },
    });
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledTimes(2);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenNthCalledWith(1, DATASET_ID, [
      RECORD_ID,
      SECOND_RECORD_ID,
    ]);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenNthCalledWith(2, OTHER_DATASET_ID, [
      RECORD_ID,
      SECOND_RECORD_ID,
    ]);
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "feedbackDirectoryAssignment.read", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: OTHER_DATASET_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test("bounds concurrent dataset Hub calls to four at a time", async () => {
    mocks.getDatasets.mockResolvedValue(
      Array.from({ length: 6 }, (_, index) => ({
        id: `cldata${(index + 100).toString().padStart(3, "0")}`,
        name: `Dataset ${index}`,
      }))
    );
    let inFlight = 0;
    let maxInFlight = 0;
    let released = false;
    const waiters: (() => void)[] = [];
    mocks.batchDeleteFeedbackRecords.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (!released) await new Promise<void>((resolve) => waiters.push(resolve));
      inFlight -= 1;
      return { data: { deletedCount: 0, deletedIds: [], notDeletedIds: [RECORD_ID] }, error: null };
    });

    const responsePromise = batchDelete({ ids: [RECORD_ID] });
    await vi.waitFor(() => expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledTimes(4));
    expect(maxInFlight).toBe(4);

    released = true;
    waiters.forEach((resolve) => resolve());
    const response = await responsePromise;

    expect(response.status).toBe(200);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledTimes(6);
    expect(maxInFlight).toBe(4);
  });

  test("returns every id as not deleted when the workspace has no assigned dataset", async () => {
    mocks.getDatasets.mockResolvedValue([]);

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: { deletedCount: 0, deletedIds: [], notDeletedIds: [RECORD_ID] },
    });
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("keeps a successful dataset's deletions when another dataset fails", async () => {
    mocks.getDatasets.mockResolvedValue([
      { id: DATASET_ID, name: "Support" },
      { id: OTHER_DATASET_ID, name: "Sales" },
    ]);
    mocks.batchDeleteFeedbackRecords
      .mockResolvedValueOnce({
        data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { status: 500, message: "boom", detail: "boom" },
      });

    const response = await batchDelete({ ids: [RECORD_ID, SECOND_RECORD_ID] });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [SECOND_RECORD_ID] },
    });
  });

  test("maps the failure when every dataset fails", async () => {
    mocks.getDatasets.mockResolvedValue([
      { id: DATASET_ID, name: "Support" },
      { id: OTHER_DATASET_ID, name: "Sales" },
    ]);
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: null,
      error: { status: 500, message: "boom", detail: "boom" },
    });

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(502);
    expect((await response.json()).detail).toBe("The feedback records could not be deleted.");
  });

  test("normalizes uppercase ids before calling the Hub", async () => {
    const upperId = RECORD_ID.toUpperCase();
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [] },
      error: null,
    });

    const response = await batchDelete({ ids: [upperId] });

    expect(response.status).toBe(200);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledWith(DATASET_ID, [RECORD_ID]);
    await expect(response.json()).resolves.toEqual({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [] },
    });
  });

  test.each([
    ["an empty ids array", { ids: [] }],
    ["more than 100 ids", { ids: batchIds(101) }],
    ["duplicate ids", { ids: [RECORD_ID, RECORD_ID] }],
    ["a malformed id", { ids: ["not-a-uuid"] }],
    ["an unsupported field", { ids: [RECORD_ID], tenantId: DATASET_ID }],
  ])("rejects %s with 400, before any Hub call", async (_label, body) => {
    const response = await batchDelete(body);

    expect(response.status).toBe(400);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("rejects a missing workspaceId before any Hub call", async () => {
    const response = await BATCH_DELETE(send("POST", `${base}/batch-delete`, { ids: [RECORD_ID] }), noParams);

    expect(response.status).toBe(400);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("accepts exactly 100 ids, the documented maximum", async () => {
    const ids = batchIds(100);
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: { deletedCount: 0, deletedIds: [], notDeletedIds: ids },
      error: null,
    });

    const response = await batchDelete({ ids });

    expect(response.status).toBe(200);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledWith(DATASET_ID, ids);
  });

  test("refuses a workspace member who isn't an organization owner or manager (ENG-1770)", async () => {
    refuse("organization.manage");

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(403);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("refuses an organization without the feedback directories entitlement", async () => {
    mocks.isEnabled.mockResolvedValue(false);

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(403);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("refuses a caller without access to the workspace's dataset", async () => {
    refuse("feedbackDirectoryAssignment.read");

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(403);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    const response = await batchDelete({ ids: [RECORD_ID] }, { headers: { "sec-fetch-site": "cross-site" } });

    expect(response.status).toBe(403);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("refuses an unauthenticated caller", async () => {
    mocks.getSession.mockResolvedValue(null);

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(401);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
  });

  test("maps an unconfigured Hub to 503", async () => {
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({ data: null, error: NOT_CONFIGURED });

    expect((await batchDelete({ ids: [RECORD_ID] })).status).toBe(503);
  });

  test("maps a Hub failure to 502 without relaying upstream internals", async () => {
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: null,
      error: { status: 500, message: "http://hub.internal:8080 exploded", detail: "internal detail" },
    });

    const response = await batchDelete({ ids: [RECORD_ID] });
    const body = await response.text();

    expect(response.status).toBe(502);
    expect(JSON.parse(body).detail).toBe("The feedback records could not be deleted.");
    expect(body).not.toContain("hub.internal");
  });

  test("maps a tenant purge conflict from the Hub to 409", async () => {
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: null,
      error: {
        status: 409,
        code: "tenant_write_conflict",
        problemDetail: "tenant data purge in progress",
        message: "409",
        detail: "409",
      },
    });

    const response = await batchDelete({ ids: [RECORD_ID] });

    expect(response.status).toBe(409);
    expect((await response.json()).detail).toBe("tenant data purge in progress");
  });
});

describe("POST /api/internal/feedback-records/contact-lookups", () => {
  test("resolves user ids to the workspace's contacts for a reader of the workspace", async () => {
    const response = await lookupContacts(["user-a", "user-b"]);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ "user-a": "clcont1111111111111111111" });
    expect(mocks.getContactIdsByUserIds).toHaveBeenCalledWith(WORKSPACE_ID, ["user-a", "user-b"]);
  });

  test("refuses a caller who can't read the workspace", async () => {
    refuse("workspace.read");
    expect((await lookupContacts(["user-a"])).status).toBe(403);
    expect(mocks.getContactIdsByUserIds).not.toHaveBeenCalled();
  });

  // ENG-3683: the same gate and answer as the feedback-source routes this table sits beside.
  test("refuses an organization without the feedback directories entitlement, saying so", async () => {
    mocks.isEnabled.mockResolvedValue(false);

    const response = await lookupContacts(["user-a"]);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toMatch(/^Unify Feedback is not enabled for this organization/);
    expect(mocks.isEnabled).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.getContactIdsByUserIds).not.toHaveBeenCalled();
  });

  test("checks the entitlement only after the caller may read the workspace", async () => {
    refuse("workspace.read");

    expect((await lookupContacts(["user-a"])).status).toBe(403);
    expect(mocks.isEnabled).not.toHaveBeenCalled();
  });

  test("answers 400 for more than 1000 ids", async () => {
    expect((await lookupContacts(Array.from({ length: 1001 }, (_, i) => `user-${i}`))).status).toBe(400);
  });

  test(`takes a ${IDENTIFIER_MAX_LENGTH}-character id and answers 400 naming one longer`, async () => {
    expect((await lookupContacts(["a".repeat(IDENTIFIER_MAX_LENGTH)])).status).toBe(200);

    mocks.getContactIdsByUserIds.mockClear();
    const response = await lookupContacts(["user-a", "a".repeat(IDENTIFIER_MAX_LENGTH + 1)]);
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "userIds.1" })]);
    expect(mocks.getContactIdsByUserIds).not.toHaveBeenCalled();
  });
});
