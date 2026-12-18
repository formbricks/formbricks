import { beforeEach, describe, expect, test, vi } from "vitest";
import { invalidateDatasetTopics } from "@/modules/ee/analysis/lib/dataset-topics";
import { createTaxonomyRun, removeTaxonomyNode, renameTaxonomyNode } from "@/modules/hub/service";
import { getSessionUserId, requireUnifyDirectoryAccess, requireUnifyDirectoryMutationAccess } from "./access";
import { removeV3TaxonomyNode, renameV3TaxonomyNode, triggerV3TaxonomyRun } from "./operations";
import {
  HUB_INTERNAL_MARKER,
  base,
  context,
  directoryId,
  hubNotFound,
  hubServerError,
  node,
  run,
} from "./operations-test-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/ee/analysis/lib/dataset-topics", () => ({ invalidateDatasetTopics: vi.fn() }));
vi.mock("@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai", () => ({
  requireTopicOrganizationAI: vi.fn().mockResolvedValue(null),
}));

vi.mock("./access", () => ({
  requireUnifyDirectoryAccess: vi.fn(),
  requireUnifyDirectoryMutationAccess: vi.fn(),
  getSessionUserId: vi.fn(),
}));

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

describe("triggerV3TaxonomyRun", () => {
  const runParams = {
    ...base,
    scopeType: "field" as const,
    sourceType: "survey",
    sourceId: "s1",
    fieldId: "q1",
  };

  test("starts a run and returns { run, inProgress }", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({ data: { run, in_progress: false }, error: null });

    const response = await triggerV3TaxonomyRun(runParams);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { run, inProgress: false } });
    expect(createTaxonomyRun).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: directoryId,
        scope_type: "field",
        source_type: "survey",
        field_id: "q1",
        actor_id: "user_1",
      })
    );
  });

  test("directory scope starts a run with scope_type=directory and no source/field", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({ data: { run, in_progress: false }, error: null });

    const response = await triggerV3TaxonomyRun({ ...base, scopeType: "directory" });

    expect(response.status).toBe(200);
    expect(createTaxonomyRun).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_id: directoryId, scope_type: "directory", actor_id: "user_1" })
    );
    const arg = vi.mocked(createTaxonomyRun).mock.calls.at(-1)?.[0];
    expect(arg).not.toHaveProperty("source_type");
    expect(arg).not.toHaveProperty("field_id");
  });

  test("returns 401 when there is no session user", async () => {
    vi.mocked(getSessionUserId).mockReturnValue(null);

    const response = await triggerV3TaxonomyRun(runParams);

    expect(response.status).toBe(401);
    expect(createTaxonomyRun).not.toHaveBeenCalled();
  });

  test("requires assigned-workspace manage and skips the Hub call when denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireUnifyDirectoryMutationAccess).mockResolvedValue(denied);

    const response = await triggerV3TaxonomyRun(runParams);

    expect(response).toBe(denied);
    expect(requireUnifyDirectoryAccess).not.toHaveBeenCalled();
    expect(createTaxonomyRun).not.toHaveBeenCalled();
  });

  test("keeps a Hub 404 as a 502 — there is no resource to report missing on a create", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await triggerV3TaxonomyRun(runParams);
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to start taxonomy generation");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({ data: null, error: hubServerError });

    const response = await triggerV3TaxonomyRun(runParams);
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to start taxonomy generation");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  /**
   * The one message on this surface that tells a user what to do next: Generate below the embedded-record
   * threshold. The Hub keeps `detail` generic and puts the real text in `invalid_params`, so this used to
   * be thrown away entirely — the request became a 502 carrying only "Failed to start taxonomy
   * generation" (ENG-2253).
   */
  test("relays the Hub's actionable 400 instead of collapsing it into a 502", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({
      data: null,
      error: {
        status: 400,
        message: `400 {"type":"https://${HUB_INTERNAL_MARKER}/validation"}`,
        detail: "",
        problemDetail: "One or more request parameters are invalid",
        invalidParams: [
          {
            name: "TaxonomyScope.tenant_id",
            reason: "at least 20 embedded text feedback records are required; found 3",
          },
        ],
      },
    });

    const response = await triggerV3TaxonomyRun(runParams);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.invalid_params[0].reason).toContain("at least 20 embedded text feedback records");
    // The Hub's own field name, relayed unchanged. The `tenant_id` -> `dataset_id` rename belongs to the
    // feedbackRecords surface, which really does expose `dataset_id`; this surface's outward identifier is
    // `directoryId`, so renaming here would name a parameter that exists on neither side.
    expect(body.invalid_params[0].name).toBe("TaxonomyScope.tenant_id");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  /**
   * A genuine upstream 503 is "unavailable, retry later"; the 502 it used to collapse into reads as "the
   * upstream is broken", and left a self-hoster no signal that a subsystem simply is not configured.
   * Distinct from the NO_CONFIG 503 above, which is about *our* missing `HUB_API_KEY`.
   */
  test("keeps a real Hub 503 a 503 rather than collapsing it into a 502", async () => {
    vi.mocked(createTaxonomyRun).mockResolvedValue({
      data: null,
      error: {
        status: 503,
        message: `503 {"type":"https://${HUB_INTERNAL_MARKER}/service-unavailable"}`,
        detail: "",
        problemDetail: "Taxonomy service is not available.",
      },
    });

    const response = await triggerV3TaxonomyRun(runParams);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.code).toBe("service_unavailable");
    // Names both candidate subsystems rather than guessing: the Hub answers 503 for taxonomy from three
    // unrelated causes, and only some are reachable from this UI.
    expect(body.detail).toContain("taxonomy and embedding configuration");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });
});

describe("renameV3TaxonomyNode", () => {
  test("returns the renamed node on success", async () => {
    const renamed = { ...node, label: "Copilot" };
    vi.mocked(renameTaxonomyNode).mockResolvedValue({ data: renamed, error: null });

    const response = await renameV3TaxonomyNode({ ...base, nodeId: node.id, label: "Copilot" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: renamed });
    // Charts offer the new label at once (ENG-6989).
    expect(invalidateDatasetTopics).toHaveBeenCalledWith(directoryId);
  });

  test("returns 404, not 502, when the node was already removed", async () => {
    vi.mocked(renameTaxonomyNode).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await renameV3TaxonomyNode({ ...base, nodeId: node.id, label: "Copilot" });
    const body = await response.json();

    expect(invalidateDatasetTopics).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
    expect(body.details).toEqual({ resource_type: "Taxonomy node", resource_id: node.id });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(renameTaxonomyNode).mockResolvedValue({ data: null, error: hubServerError });

    const response = await renameV3TaxonomyNode({ ...base, nodeId: node.id, label: "Copilot" });
    const body = await response.json();

    expect(invalidateDatasetTopics).not.toHaveBeenCalled();
    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to rename taxonomy node");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("requires assigned-workspace manage and skips the Hub call when denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireUnifyDirectoryMutationAccess).mockResolvedValue(denied);

    const response = await renameV3TaxonomyNode({ ...base, nodeId: node.id, label: "Copilot" });

    expect(response).toBe(denied);
    expect(requireUnifyDirectoryAccess).not.toHaveBeenCalled();
    expect(renameTaxonomyNode).not.toHaveBeenCalled();
  });
});

describe("removeV3TaxonomyNode", () => {
  test("returns 204 on success", async () => {
    vi.mocked(removeTaxonomyNode).mockResolvedValue({ data: node, error: null });

    const response = await removeV3TaxonomyNode({ ...base, nodeId: node.id });

    expect(response.status).toBe(204);
    expect(invalidateDatasetTopics).toHaveBeenCalledWith(directoryId);
  });

  test("returns 404, not 502, when the node was already removed", async () => {
    vi.mocked(removeTaxonomyNode).mockResolvedValue({ data: null, error: hubNotFound });

    const response = await removeV3TaxonomyNode({ ...base, nodeId: node.id });
    const body = await response.json();

    expect(invalidateDatasetTopics).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
    expect(body.details).toEqual({ resource_type: "Taxonomy node", resource_id: node.id });
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("returns 502 with a sanitized detail on a Hub 5xx", async () => {
    vi.mocked(removeTaxonomyNode).mockResolvedValue({ data: null, error: hubServerError });

    const response = await removeV3TaxonomyNode({ ...base, nodeId: node.id });
    const body = await response.json();

    // A refused remove changed no labels, so the cached ones stay.
    expect(invalidateDatasetTopics).not.toHaveBeenCalled();
    expect(response.status).toBe(502);
    expect(body.detail).toBe("Failed to remove taxonomy node");
    expect(JSON.stringify(body)).not.toContain(HUB_INTERNAL_MARKER);
  });

  test("requires assigned-workspace manage and skips the Hub call when denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    vi.mocked(requireUnifyDirectoryMutationAccess).mockResolvedValue(denied);

    const response = await removeV3TaxonomyNode({ ...base, nodeId: node.id });

    expect(response).toBe(denied);
    expect(requireUnifyDirectoryAccess).not.toHaveBeenCalled();
    expect(removeTaxonomyNode).not.toHaveBeenCalled();
  });
});
