import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import type { FeedbackRecordData, TaxonomyNode, TaxonomyRun } from "@/modules/hub/types";

export const workspaceId = "clxx1234567890123456789012";
export const directoryId = "clfd1234567890123456789012";
export const context: V3WorkspaceContext = { workspaceId, organizationId: "org_1" };
export const base = { authentication: null, workspaceId, directoryId, requestId: "req_1", instance: "/x" };

export const field = {
  tenant_id: directoryId,
  source_type: "survey",
  source_id: "s1",
  field_id: "q1",
  record_count: 800,
  embedding_count: 800,
};

export const run: TaxonomyRun = {
  id: "run-uuid",
  tenant_id: directoryId,
  source_type: "survey",
  source_id: "s1",
  field_id: "q1",
  status: "succeeded",
  record_count: 800,
  embedding_count: 800,
  cluster_count: 5,
  node_count: 10,
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
};

export const node: TaxonomyNode = {
  id: "node-uuid",
  run_id: run.id,
  node_type: "branch",
  label: "AI Assistant",
  level: 1,
  sort_order: 0,
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
};

/**
 * Hub failures, shaped the way the SDK actually produces them: it has no `message` field to read off an
 * RFC 9457 body, so it stringifies the whole body — internal problem URLs included — into `message`.
 * Nothing built from these may reach the response, which is what the `toContain` guards below check.
 */
export const HUB_INTERNAL_MARKER = "hub.formbricks.com/problems";
export const hubNotFound = {
  status: 404,
  message: `404 {"type":"https://${HUB_INTERNAL_MARKER}/not-found","title":"Not Found"}`,
  detail: "",
};
export const hubServerError = {
  status: 500,
  message: `500 {"type":"https://${HUB_INTERNAL_MARKER}/internal","title":"Internal Server Error"}`,
  detail: "",
};

export const record: FeedbackRecordData = {
  id: "rec-1",
  collected_at: "2026-07-01T00:00:00.000Z",
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
  field_id: "q1",
  field_type: "text",
  source_type: "survey",
  submission_id: "sub-1",
  tenant_id: directoryId,
  value_text: "Love the assistant",
};
