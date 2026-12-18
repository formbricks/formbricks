import { describe, expect, test } from "vitest";
import type { TopicProcessingJobZodType } from "@formbricks/api-v3-schemas";
import {
  type TTopicJob,
  getTopicJobProcessedRecords,
  getTopicJobProgress,
  getTopicJobStatus,
} from "./job-status";

const job = (overrides: Partial<TopicProcessingJobZodType> = {}): TopicProcessingJobZodType => ({
  budget: {
    compute_batch_limit: 10,
    active_compute_milliseconds_limit: 60_000,
    compute_batches: 0,
    active_compute_milliseconds: 0,
    total_compute_batches: 0,
    total_active_compute_milliseconds: 0,
    resume_count: 0,
  },
  id: "00000000-0000-4000-8000-000000000001",
  run_id: "00000000-0000-4000-8000-000000000002",
  kind: "refresh",
  state: "running",
  phase: "classification",
  discovery_record_count: 100,
  discovery_completed_count: 100,
  discovery_candidate_count: 0,
  tree_id: "00000000-0000-4000-8000-000000000003",
  tree_revision: 1,
  context: { graph_id: null, revision: 0, configuration_revision: 0 },
  record_count: 900,
  completed_count: 0,
  failed_count: 0,
  excluded_count: 0,
  reason: null,
  cutoff: "2026-12-01T00:00:00Z",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...overrides,
});

describe("getTopicJobStatus", () => {
  test("a budget pause is resumable and says so", () => {
    expect(getTopicJobStatus(job({ state: "incomplete", reason: "processing_budget" }), false)).toMatchObject(
      {
        shownState: "incomplete",
        resumable: true,
        needsDraftRebuild: false,
        notice: "budget_paused",
      }
    );
  });

  test("a public job whose records failed shows as Incomplete and counts what is left", () => {
    expect(
      getTopicJobStatus(
        job({ state: "failed", reason: "classification_failed", failed_count: 3, resumable: true }),
        false
      )
    ).toMatchObject({
      shownState: "incomplete",
      resumable: true,
      unfinished: 3,
      notice: "records_unfinished",
    });
    expect(
      getTopicJobStatus(job({ state: "failed", reason: "classification_failed", resumable: true }), false)
        .notice
    ).toBe("records_unfinished_unknown");
  });

  test.each(["refresh", "incoming", "weekly"] as const)(
    "a failed %s names unfinished records even when it cannot resume",
    (kind) => {
      const failed = job({
        kind,
        state: "failed",
        reason: "classification_failed",
        failed_count: 1,
        resumable: false,
      });
      expect(getTopicJobStatus(failed, false)).toMatchObject({
        shownState: "failed",
        resumable: false,
        unfinished: 1,
        notice: "records_unfinished",
      });
    }
  );

  test("a failed refresh reports explicit failures even when the discovery sample is complete", () => {
    const failed = job({ state: "failed", phase: "discovery", failed_count: 2, resumable: false });
    expect(getTopicJobStatus(failed, false)).toMatchObject({
      unfinished: 2,
      notice: "records_unfinished",
    });
  });

  test("in discovery, the unread sample records are what is left", () => {
    expect(
      getTopicJobStatus(
        job({
          state: "failed",
          reason: "discovery_failed",
          phase: "discovery",
          discovery_record_count: 100,
          discovery_completed_count: 60,
        }),
        false
      ).unfinished
    ).toBe(40);
  });

  test("a failure Resume can't recover stays red with its own outcome", () => {
    expect(
      getTopicJobStatus(job({ state: "failed", reason: "classification_failed", resumable: false }), false)
    ).toMatchObject({
      shownState: "failed",
      resumable: false,
      notice: "outcome",
    });
    expect(getTopicJobStatus(job({ state: "failed", reason: "other" }), false)).toMatchObject({
      shownState: "failed",
      resumable: false,
      notice: "outcome",
    });
    expect(
      getTopicJobStatus(job({ kind: "initial", state: "failed", reason: "classification_failed" }), false)
        .shownState
    ).toBe("failed");
  });

  test.each(["unsupported", "incomplete"] as const)(
    "unfinished %s work follows Hub retry eligibility",
    (state) => {
      expect(
        getTopicJobStatus(job({ state, reason: "processing_limit", resumable: true, failed_count: 2 }), false)
      ).toMatchObject({
        shownState: "incomplete",
        resumable: true,
        unfinished: 2,
        notice: "records_unfinished",
      });
      expect(getTopicJobStatus(job({ state, resumable: false }), false).resumable).toBe(false);
    }
  );

  test("older Hub failures do not promise a Resume it may refuse", () => {
    expect(
      getTopicJobStatus(job({ state: "failed", reason: "classification_failed" }), false).resumable
    ).toBe(false);
  });

  test("a draft is rebuilt, not resumed, once it is out of date or its records failed", () => {
    const draft: TTopicJob = { ...job({ state: "completed" }), kind: "draft" };
    expect(getTopicJobStatus(draft, true)).toMatchObject({
      shownState: "stale",
      needsDraftRebuild: true,
      notice: "draft_out_of_date",
    });
    expect(
      getTopicJobStatus({ ...draft, state: "incomplete", reason: "processing_budget" }, true).resumable
    ).toBe(false);
    expect(getTopicJobStatus({ ...draft, state: "failed", failed_count: 2 }, false)).toMatchObject({
      needsDraftRebuild: true,
      notice: "draft_records_unfinished",
    });
  });
});

describe("getTopicJobProgress", () => {
  test("counts discovery and classification as one forward-moving share", () => {
    expect(
      getTopicJobProgress(job({ phase: "discovery", discovery_completed_count: 50, record_count: 900 }))
    ).toBe(0.05);
    expect(getTopicJobProgress(job({ completed_count: 400, failed_count: 50 }))).toBe(0.5);
    expect(getTopicJobProgress(job({ state: "completed", completed_count: 0 }))).toBe(1);
    expect(
      getTopicJobProgress(job({ discovery_record_count: 0, discovery_completed_count: 0, record_count: 0 }))
    ).toBe(0);
  });
});

describe("getTopicJobProcessedRecords", () => {
  test("excludes the failed record from a failed refresh", () => {
    const refresh = job({
      state: "failed",
      phase: "classification",
      completed_count: 229,
      failed_count: 1,
      record_count: 230,
      resumable: false,
    });
    expect(getTopicJobProcessedRecords(refresh)).toBe(229);
  });

  test("counts sorted records only, not the weighted discovery share", () => {
    const sorting = job({ completed_count: 400, failed_count: 50 });
    expect(getTopicJobProgress(sorting)).toBe(0.5);
    expect(getTopicJobProcessedRecords(sorting)).toBe(400);
    expect(getTopicJobProcessedRecords(job({ phase: "discovery", discovery_completed_count: 50 }))).toBe(0);
    expect(getTopicJobProcessedRecords(job({ state: "completed", completed_count: 0 }))).toBe(900);
  });
});
