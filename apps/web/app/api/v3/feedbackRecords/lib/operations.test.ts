import {
  base,
  directoryId,
  otherDirectoryId,
  record,
  sessionAuth,
  workspaceId,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { can } from "@/lib/authorization";
import { getFeedbackDirectoriesByWorkspaceId } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { listFeedbackRecords, retrieveFeedbackRecord } from "@/modules/hub/service";
import { getV3FeedbackRecord, listV3FeedbackDatasets, listV3FeedbackRecords } from "./operations";

describe("shared authorization + tenant resolution", () => {
  test("returns the auth Response and skips downstream work when access is denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(denied);

    const response = await listV3FeedbackRecords(base);

    expect(response).toBe(denied);
    expect(getIsFeedbackDirectoriesEnabled).not.toHaveBeenCalled();
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("returns 403 when the feedbackDirectories feature is not licensed", async () => {
    vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(false);

    const response = await listV3FeedbackRecords(base);

    expect(response.status).toBe(403);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("denies when the exact dataset assignment is not authorized", async () => {
    vi.mocked(can).mockResolvedValue(false);

    const response = await listV3FeedbackRecords({ ...base, authentication: sessionAuth });

    expect(response.status).toBe(403);
    expect(can).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "feedbackDirectoryAssignment.read", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: directoryId,
      workspaceId,
    });
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("keeps central evaluator failures operational instead of converting them to denial", async () => {
    vi.mocked(can).mockRejectedValue(new Error("evaluator unavailable"));

    const response = await listV3FeedbackRecords({ ...base, authentication: sessionAuth });

    expect(response.status).toBe(500);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  // An agent can only help the user if the dead-end says who does what, and where — so the detail has
  // to name the role and the settings location, not just the problem.
  test("returns an actionable 422 when no dataset is assigned to the workspace", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([]);

    const response = await listV3FeedbackRecords(base);
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.detail).toContain("organization owner or manager");
    expect(body.detail).toContain("Settings → Organization → Feedback Datasets");
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });

  test("returns 400 when multiple datasets exist and none is specified", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: directoryId, name: "A" },
      { id: otherDirectoryId, name: "B" },
    ]);

    const response = await listV3FeedbackRecords(base);

    expect(response.status).toBe(400);
  });

  // The resolver normalises the id it hands back as `dataset_id`, so a caller echoing that value on its
  // next request must still match. Comparing the raw id would 403 a legitimate round trip.
  test("accepts the normalised datasetId it would have echoed back", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: ` ${directoryId} `, name: "Support" },
    ]);
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 50, next_cursor: undefined },
      error: null,
    });

    const response = await listV3FeedbackRecords({ ...base, datasetId: directoryId });

    expect(response.status).toBe(200);
    expect(vi.mocked(listFeedbackRecords).mock.calls[0][0].tenant_id).toBe(directoryId);
  });

  test("returns 403 when an explicit datasetId is not assigned to the workspace", async () => {
    const response = await listV3FeedbackRecords({ ...base, datasetId: otherDirectoryId });

    expect(response.status).toBe(403);
    expect(listFeedbackRecords).not.toHaveBeenCalled();
  });
});

describe("listV3FeedbackDatasets", () => {
  test("returns the workspace's active datasets", async () => {
    const response = await listV3FeedbackDatasets(base);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ id: directoryId, name: "Support" }],
      meta: { nextCursor: null, totalCount: 1 },
    });
  });

  // This operation stops at the shared access+entitlement gate rather than the tenant resolver, so its
  // own denial branches need pinning too.
  test("returns the auth Response when workspace access is denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(denied);

    const response = await listV3FeedbackDatasets(base);

    expect(response).toBe(denied);
    expect(getFeedbackDirectoriesByWorkspaceId).not.toHaveBeenCalled();
  });

  test("returns 403 when the feedbackDirectories feature is not licensed", async () => {
    vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(false);

    const response = await listV3FeedbackDatasets(base);

    expect(response.status).toBe(403);
    expect(getFeedbackDirectoriesByWorkspaceId).not.toHaveBeenCalled();
  });

  test("returns an empty list when the workspace has no dataset", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([]);

    const response = await listV3FeedbackDatasets(base);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [], meta: { nextCursor: null, totalCount: 0 } });
  });
});

describe("listV3FeedbackRecords", () => {
  test("auto-resolves the single dataset as the Hub tenant and returns serialized records", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: {
        data: [{ ...record, taxonomy: { status: "unclassified", run_id: "run-1", path: [] } }],
        limit: 50,
        next_cursor: "next",
      },
      error: null,
    });

    const response = await listV3FeedbackRecords({ ...base, source_type: "survey", field_type: "text" });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(listFeedbackRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: directoryId,
        limit: 50,
        // Single-valued on our side, sent as a one-element OR list since Hub 0.8.4 made these repeatable.
        source_type: ["survey"],
        field_type: ["text"],
      })
    );
    expect(body.meta).toEqual({
      limit: 50,
      nextCursor: "next",
      datasetId: directoryId,
      datasetName: "Support",
    });
    expect(body.data[0].id).toBe(record.id);
    expect(body.data[0].value_text).toBe("Love it");
    expect(body.data[0]).not.toHaveProperty("taxonomy");
    expect(retrieveFeedbackRecord).not.toHaveBeenCalled();
  });

  // An empty list used to be ambiguous — a caller could not tell "this dataset has no matching records"
  // from "I don't know which dataset was searched", and had to make a second call to find out. The
  // response now names the dataset it resolved, empty or not.
  test("names the resolved dataset even when no records match", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 50, next_cursor: undefined },
      error: null,
    });

    const body = await (await listV3FeedbackRecords(base)).json();

    expect(body.data).toEqual([]);
    expect(body.meta.datasetId).toBe(directoryId);
    expect(body.meta.datasetName).toBe("Support");
  });

  test("names the dataset the caller asked for when one is given explicitly", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: directoryId, name: "Support" },
      { id: otherDirectoryId, name: "Sales" },
    ]);
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [], limit: 50, next_cursor: undefined },
      error: null,
    });

    const body = await (await listV3FeedbackRecords({ ...base, datasetId: otherDirectoryId })).json();

    expect(body.meta.datasetId).toBe(otherDirectoryId);
    expect(body.meta.datasetName).toBe("Sales");
  });

  // The Hub's `tenant_id` is Hub-internal vocabulary; the outward-facing name is `dataset_id`. Same
  // value, and `tenant_id` must not appear in a response at all.
  test("emits the tenant as dataset_id and never as tenant_id", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: { data: [record], limit: 50, next_cursor: undefined },
      error: null,
    });

    const body = await (await listV3FeedbackRecords(base)).json();

    expect(body.data[0].dataset_id).toBe(directoryId);
    expect(body.data[0]).not.toHaveProperty("tenant_id");
    expect(JSON.stringify(body)).not.toContain("tenant_id");
  });

  test("maps a Hub rate-limit error to 429", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 429, message: "slow down", detail: "slow down" },
    });

    const response = await listV3FeedbackRecords(base);

    expect(response.status).toBe(429);
  });

  test("maps a Hub server/unreachable error to 502 without leaking the detail", async () => {
    vi.mocked(listFeedbackRecords).mockResolvedValue({
      data: null,
      error: { status: 0, message: "ECONNREFUSED at 10.0.0.1", detail: "ECONNREFUSED at 10.0.0.1" },
    });

    const response = await listV3FeedbackRecords(base);
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
  });
});

describe("getV3FeedbackRecord", () => {
  const getBase = { ...base, feedbackRecordId: record.id };

  test("returns the record when its tenant belongs to the workspace", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, taxonomy: { status: "no_active_taxonomy", run_id: null, path: [] } },
      error: null,
    });

    const response = await getV3FeedbackRecord(getBase);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      id: record.id,
      taxonomy: { status: "no_active_taxonomy", run_id: null, path: [] },
    });
    expect(retrieveFeedbackRecord).toHaveBeenCalledTimes(1);
  });

  test("returns the current classified path", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: {
        ...record,
        taxonomy: {
          status: "classified",
          run_id: "run-1",
          path: [{ id: "node-1", label: "Login", level: 1, node_type: "branch" }],
        },
      },
      error: null,
    });

    const body = await (await getV3FeedbackRecord(getBase)).json();

    expect(body.data.taxonomy).toEqual({
      status: "classified",
      run_id: "run-1",
      path: [{ id: "node-1", label: "Login", level: 1, node_type: "branch" }],
    });
  });

  test("distinguishes a record outside the active run", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, taxonomy: { status: "unclassified", run_id: "run-2", path: [] } },
      error: null,
    });

    const body = await (await getV3FeedbackRecord(getBase)).json();

    expect(body.data.taxonomy).toEqual({ status: "unclassified", run_id: "run-2", path: [] });
  });

  test("returns 403 (no existence oracle) when the record belongs to another tenant", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });

    const response = await getV3FeedbackRecord(getBase);

    expect(response.status).toBe(403);
  });

  test("returns 403 when the Hub reports 404 (indistinguishable from cross-tenant)", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });

    const response = await getV3FeedbackRecord(getBase);

    expect(response.status).toBe(403);
  });

  // The no-existence-oracle guarantee: cross-tenant and not-found must be byte-identical, not merely
  // both 403 — a one-sided message tweak would otherwise silently reopen the oracle.
  test("returns an identical body for cross-tenant and not-found", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });
    const crossTenant = await getV3FeedbackRecord(getBase).then((r) => r.json());

    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 404, message: "not found", detail: "not found" },
    });
    const notFound = await getV3FeedbackRecord(getBase).then((r) => r.json());

    expect(crossTenant).toEqual(notFound);
  });

  // A Hub failure that isn't a 404 is an upstream problem, not an authorization one — collapsing it into
  // the 403 would tell the caller its permissions are wrong when the service is simply down.
  test("maps a non-404 Hub failure on retrieval to 502, not 403", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: null,
      error: { status: 500, message: "boom", detail: "boom" },
    });

    const response = await getV3FeedbackRecord(getBase);

    expect(response.status).toBe(502);
  });

  test("keeps an older Hub's record available with unavailable taxonomy", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({ data: record, error: null });

    const response = await getV3FeedbackRecord(getBase);

    expect(response.status).toBe(200);
    expect((await response.json()).data.taxonomy).toBeNull();
  });

  test("keeps the record available when Hub's supplementary lookup failed", async () => {
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, taxonomy: null },
      error: null,
    });

    const response = await getV3FeedbackRecord(getBase);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.taxonomy).toBeNull();
  });

  test("rejects a record from another directory the workspace owns when a directory is named", async () => {
    vi.mocked(getFeedbackDirectoriesByWorkspaceId).mockResolvedValue([
      { id: directoryId, name: "A" },
      { id: otherDirectoryId, name: "B" },
    ]);
    vi.mocked(retrieveFeedbackRecord).mockResolvedValue({
      data: { ...record, tenant_id: otherDirectoryId },
      error: null,
    });

    const response = await getV3FeedbackRecord({ ...getBase, datasetId: directoryId });

    expect(response.status).toBe(403);
  });
});
