import { randomUUID } from "node:crypto";

/** Synthetic bare Hub metadata; no provider or semantic-quality claim. */
export const topicJob = (tenantId: string) => ({
  id: randomUUID(),
  tenant_id: tenantId,
  run_id: randomUUID(),
  tree_id: randomUUID(),
  tree_revision: 7,
  kind: "refresh",
  state: "queued",
  phase: "discovery",
  discovery_record_count: 35,
  discovery_completed_count: 0,
  discovery_candidate_count: 0,
  context: { graph_id: null, revision: 0, configuration_revision: 0 },
  record_count: 35,
  completed_count: 0,
  failed_count: 0,
  excluded_count: 0,
  reason: null,
  cutoff: "2026-12-10T00:00:00.000Z",
  created_at: "2026-12-10T00:00:00.000Z",
  updated_at: "2026-12-10T00:00:00.000Z",
  budget: {
    compute_batch_limit: 1000,
    active_compute_milliseconds_limit: 1800000,
    compute_batches: 0,
    active_compute_milliseconds: 0,
    total_compute_batches: 0,
    total_active_compute_milliseconds: 0,
    resume_count: 0,
  },
});
