import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  getActiveTaxonomyTree,
  getTaxonomyRun,
  listTaxonomyFields,
  listTaxonomyNodeRecordCounts,
  listTaxonomyNodeRecords,
  listTaxonomyRuns,
} from "@/modules/hub/service";
import { NO_CONFIG_ERROR } from "@/modules/hub/utils";
import { getSessionUserId, requireUnifyDirectoryAccess, requireUnifyDirectoryMutationAccess } from "./access";
import {
  getV3TaxonomyNodeRecordCounts,
  getV3TaxonomyNodeRecords,
  getV3TaxonomyRun,
  getV3TaxonomyState,
  listV3TaxonomyFields,
} from "./operations";
import {
  HUB_INTERNAL_MARKER,
  base,
  context,
  field,
  hubNotFound,
  hubServerError,
  node,
  record,
  run,
} from "./operations-test-fixtures";

vi.mock("server-only", () => ({}));

vi.mock("./access", () => ({
  requireUnifyDirectoryAccess: vi.fn(),
  requireUnifyDirectoryMutationAccess: vi.fn(),
  getSessionUserId: vi.fn(),
}));

vi.mock("@/modules/ee/analysis/lib/dataset-topics", () => ({ invalidateDatasetTopics: vi.fn() }));

vi.mock("@/modules/hub/service", () => ({
  listTaxonomyFields: vi.fn(),
  getActiveTaxonomyTree: vi.fn(),
  listTaxonomyRuns: vi.fn(),
  getTaxonomyRun: vi.fn(),
  createTaxonomyRun: vi.fn(),
  listTaxonomyNodeRecords: vi.fn(),
  listTaxonomyNodeRecordCounts: vi.fn(),
  renameTaxonomyNode: vi.fn(),
  removeTaxonomyNode: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireUnifyDirectoryAccess).mockResolvedValue(context);
  vi.mocked(requireUnifyDirectoryMutationAccess).mockResolvedValue(context);
  vi.mocked(getSessionUserId).mockReturnValue("user_1");
});

describe("listV3TaxonomyFields", () => {
  test("returns fields with unavailable=false on success", async () => {
    vi.mocked(listTaxonomyFields).mockResolvedValue({ data: { data: [field] }, error: null });

    const response = await listV3TaxonomyFields(base);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { fields: [field], unavailable: false } });
  });

  test("returns 200 with a bare unavailable=true on a Hub error (no false gate, no Hub text)", async () => {
    vi.mocked(listTaxonomyFields).mockResolvedValue({ data: null, error: hubServerError });

    const response = await listV3TaxonomyFields(base);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ fields: [], unavailable: true });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns the auth Response and skips the Hub call when access is denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireUnifyDirectoryAccess).mockResolvedValue(denied);

    const response = await listV3TaxonomyFields(base);

    expect(response).toBe(denied);
    expect(listTaxonomyFields).not.toHaveBeenCalled();
  });
});

describe("getV3TaxonomyState", () => {
  const stateParams = {
    ...base,
    scopeType: "field" as const,
    sourceType: "survey",
    sourceId: "s1",
    fieldId: "q1",
  };

  test("returns the active tree + runs on success", async () => {
    vi.mocked(getActiveTaxonomyTree).mockResolvedValue({ data: { run, root: node }, error: null });
    vi.mocked(listTaxonomyRuns).mockResolvedValue({ data: { data: [run] }, error: null });

    const response = await getV3TaxonomyState(stateParams);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.activeTree).toEqual({ run, root: node });
    expect(body.data.runs).toEqual([run]);
    expect(body.data.unavailable).toBe(false);
  });

  test("treats a 404 active tree as 'no taxonomy yet' (activeTree null, not unavailable)", async () => {
    vi.mocked(getActiveTaxonomyTree).mockResolvedValue({
      data: null,
      error: { status: 404, message: "no active tree", detail: "" },
    });
    vi.mocked(listTaxonomyRuns).mockResolvedValue({ data: { data: [] }, error: null });

    const response = await getV3TaxonomyState(stateParams);
    const body = await response.json();

    expect(body.data.activeTree).toBeNull();
    expect(body.data.unavailable).toBe(false);
  });

  test("returns a bare unavailable=true when the runs call errors, without the Hub's own text", async () => {
    vi.mocked(getActiveTaxonomyTree).mockResolvedValue({ data: null, error: hubServerError });
    vi.mocked(listTaxonomyRuns).mockResolvedValue({ data: null, error: hubServerError });

    const response = await getV3TaxonomyState(stateParams);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ activeTree: null, runs: [], unavailable: true });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("flags a tree outage without the Hub's own text when only the tree call errors", async () => {
    vi.mocked(getActiveTaxonomyTree).mockResolvedValue({ data: null, error: hubServerError });
    vi.mocked(listTaxonomyRuns).mockResolvedValue({ data: { data: [run] }, error: null });

    const response = await getV3TaxonomyState(stateParams);
    const body = await response.json();

    expect(body.data).toEqual({ activeTree: null, runs: [run], unavailable: true });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });
});

describe("getV3TaxonomyRun", () => {
  test("returns the run on success", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({ data: run, error: null });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: run });
  });

  test("returns 404, not 502, when the Hub does not have the run", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.code).toBe("not_found");
    expect(body.detail).toBe("Taxonomy run not found");
    expect(body.details).toEqual({ resource_type: "Taxonomy run", resource_id: run.id });
    // Only the id the caller already sent — no run payload, and none of the Hub's own error text.
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
    expect(JSON.stringify(body)).not.toContain(run.tenant_id);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({ data: null, error: hubServerError });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to load taxonomy run");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 on a connection failure, which has no status", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({
      data: null,
      error: { status: 0, message: "Connection error.", detail: "Connection error." },
    });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });

    expect(response.status).toBe(502);
  });

  test("returns 503 when the Hub integration is not configured", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({ data: null, error: { ...NO_CONFIG_ERROR } });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.code).toBe("service_unavailable");
    // The sentinel names the env var; the response must not.
    expect(body.detail).not.toContain("HUB_API_KEY");
  });

  test("returns 502 when the Hub reports success but no payload", async () => {
    vi.mocked(getTaxonomyRun).mockResolvedValue({ data: null, error: null });

    const response = await getV3TaxonomyRun({ ...base, runId: run.id });

    expect(response.status).toBe(502);
  });
});

describe("getV3TaxonomyNodeRecordCounts", () => {
  test("returns the per-node counts on success", async () => {
    const counts = [{ node_id: node.id, record_count: 12 }];
    vi.mocked(listTaxonomyNodeRecordCounts).mockResolvedValue({ data: { counts }, error: null });

    const response = await getV3TaxonomyNodeRecordCounts({ ...base, runId: run.id });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { counts } });
  });

  test("returns 404, not 502, when the Hub does not have the run", async () => {
    vi.mocked(listTaxonomyNodeRecordCounts).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await getV3TaxonomyNodeRecordCounts({ ...base, runId: run.id });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.details).toEqual({ resource_type: "Taxonomy run", resource_id: run.id });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(listTaxonomyNodeRecordCounts).mockResolvedValue({ data: null, error: hubServerError });

    const response = await getV3TaxonomyNodeRecordCounts({ ...base, runId: run.id });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to load record counts");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });
});

describe("getV3TaxonomyNodeRecords", () => {
  test("returns the record sample with the applied limit in meta", async () => {
    vi.mocked(listTaxonomyNodeRecords).mockResolvedValue({
      data: { data: [record], limit: 100 },
      error: null,
    });

    const response = await getV3TaxonomyNodeRecords({ ...base, nodeId: node.id, limit: 100 });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([record]);
    expect(body.meta).toEqual({ limit: 100 });
  });

  test("returns 404, not 502, when the Hub does not have the node", async () => {
    vi.mocked(listTaxonomyNodeRecords).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await getV3TaxonomyNodeRecords({ ...base, nodeId: node.id, limit: 100 });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.details).toEqual({ resource_type: "Taxonomy node", resource_id: node.id });
    // No record sample leaks onto the not-found path.
    expect(body).not.toHaveProperty("data");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(listTaxonomyNodeRecords).mockResolvedValue({ data: null, error: hubServerError });

    const response = await getV3TaxonomyNodeRecords({ ...base, nodeId: node.id, limit: 100 });
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to load feedback records");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });
});
