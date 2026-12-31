import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { POST as BATCH_DELETE } from "./route";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  getSession: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  resolveWorkspace: vi.fn(),
  isEnabled: vi.fn(),
  getDatasets: vi.fn(),
  batchDeleteFeedbackRecords: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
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
  retrieveFeedbackRecord: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
  batchDeleteFeedbackRecords: mocks.batchDeleteFeedbackRecords,
}));
vi.mock("@/modules/ee/unify-feedback/lib/contacts", () => ({ getContactIdsByUserIds: vi.fn() }));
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
const NOT_CONFIGURED = { ...NO_CONFIG_ERROR };

type TOptions = { headers?: Record<string, string>; query?: string };
const noParams = { params: Promise.resolve({}) } as never;
const batchDelete = (body: unknown, { headers, query = `?workspaceId=${WORKSPACE_ID}` }: TOptions = {}) =>
  BATCH_DELETE(
    new NextRequest(`http://localhost/api/internal/feedback-records/batch-delete${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(headers ?? SAME_ORIGIN_HEADERS) },
      body: JSON.stringify(body),
    }),
    noParams
  );
const batchIds = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `0197f5c8-9d3a-7b2e-8f41-${index.toString(16).padStart(12, "0")}`
  );

const refuse = (refused: string) =>
  mocks.assertCan.mockImplementation((_actor: unknown, action: string) =>
    action === refused ? Promise.reject(new AuthorizationError("Not authorized")) : Promise.resolve(undefined)
  );
const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({ workspaceId, organizationId: ORG_ID })
  );
  mocks.isEnabled.mockResolvedValue(true);
  mocks.getDatasets.mockResolvedValue([{ id: DATASET_ID, name: "Support" }]);
  mocks.batchDeleteFeedbackRecords.mockResolvedValue({
    data: { deletedCount: 0, deletedIds: [], notDeletedIds: [] },
    error: null,
  });
  mocks.applyRateLimit.mockResolvedValue(undefined);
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
        requestedIds: [RECORD_ID, SECOND_RECORD_ID],
        deletedIdsByDataset: { [DATASET_ID]: [RECORD_ID] },
      },
    });
    expect(lastAudit()).not.toHaveProperty("oldObject.failedDatasetIds");
  });

  test("fans out across every assigned dataset and merges deleted ids in request order", async () => {
    mocks.getDatasets.mockResolvedValue([
      { id: DATASET_ID, name: "Support" },
      { id: OTHER_DATASET_ID, name: "Sales" },
    ]);
    mocks.batchDeleteFeedbackRecords.mockImplementation((tenantId: string) =>
      Promise.resolve(
        tenantId === DATASET_ID
          ? {
              data: { deletedCount: 1, deletedIds: [SECOND_RECORD_ID], notDeletedIds: [RECORD_ID] },
              error: null,
            }
          : {
              data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [SECOND_RECORD_ID] },
              error: null,
            }
      )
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
    expect(lastAudit()).toHaveProperty("oldObject.deletedIdsByDataset", {
      [DATASET_ID]: [SECOND_RECORD_ID],
      [OTHER_DATASET_ID]: [RECORD_ID],
    });
  });

  test("calls the Hub only for the named datasets when the request names them", async () => {
    mocks.getDatasets.mockResolvedValue([
      { id: DATASET_ID, name: "Support" },
      { id: OTHER_DATASET_ID, name: "Sales" },
    ]);
    mocks.batchDeleteFeedbackRecords.mockResolvedValue({
      data: { deletedCount: 1, deletedIds: [RECORD_ID], notDeletedIds: [] },
      error: null,
    });

    const response = await batchDelete({ ids: [RECORD_ID], datasetIds: [OTHER_DATASET_ID] });

    expect(response.status).toBe(200);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(mocks.batchDeleteFeedbackRecords).toHaveBeenCalledWith(OTHER_DATASET_ID, [RECORD_ID]);
    expect(lastAudit()?.oldObject).toMatchObject({
      datasetIds: [OTHER_DATASET_ID],
      deletedIdsByDataset: { [OTHER_DATASET_ID]: [RECORD_ID] },
    });
  });

  test("refuses a named dataset that is not assigned to the workspace, before any Hub call", async () => {
    const response = await batchDelete({ ids: [RECORD_ID], datasetIds: [DATASET_ID, OTHER_DATASET_ID] });

    expect(response.status).toBe(403);
    expect(mocks.batchDeleteFeedbackRecords).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({
      status: "failure",
      oldObject: { requestedIds: [RECORD_ID], datasetIds: [DATASET_ID, OTHER_DATASET_ID] },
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
    expect(lastAudit()).toMatchObject({
      status: "success",
      oldObject: {
        deletedIdsByDataset: { [DATASET_ID]: [RECORD_ID] },
        failedDatasetIds: [OTHER_DATASET_ID],
      },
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
    const response = await batchDelete({ ids: [RECORD_ID] }, { query: "" });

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
    expect(lastAudit()).toMatchObject({
      status: "failure",
      oldObject: { workspaceId: WORKSPACE_ID, requestedIds: [RECORD_ID] },
    });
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
