import type { TFunction } from "i18next";
import type { TaxonomyRun } from "@/modules/hub/types";

/** Closed domain variants keep every translated branch visible to the translation scanner. */
export const topicActions = (t: TFunction) => ({
  add: {
    label: t("workspace.unify.topic_management.add"),
    description: t("workspace.unify.topic_management.add_description"),
  },
  rename: {
    label: t("workspace.unify.topic_management.rename"),
    description: t("workspace.unify.topic_management.rename_description"),
  },
  move: {
    label: t("workspace.unify.topic_management.move"),
    description: t("workspace.unify.topic_management.move_description"),
  },
  merge: {
    label: t("workspace.unify.topic_management.merge"),
    description: t("workspace.unify.topic_management.merge_description"),
  },
  remove: {
    label: t("workspace.unify.topic_management.remove"),
    description: t("workspace.unify.topic_management.remove_description"),
  },
});

export const topicJobLabels = (t: TFunction) => ({
  kind: {
    initial: t("workspace.unify.topic_management.job_kind.initial"),
    incoming: t("workspace.unify.topic_management.job_kind.incoming"),
    refresh: t("workspace.unify.topic_management.job_kind.refresh"),
    weekly: t("workspace.unify.topic_management.job_kind.weekly"),
    draft: t("workspace.unify.topic_management.job_kind.draft"),
    draft_catchup: t("workspace.unify.topic_management.job_kind.draft_catchup"),
  },
  state: {
    queued: t("workspace.unify.topic_management.job_state.queued"),
    running: t("workspace.unify.topic_management.job_state.running"),
    completed: t("workspace.unify.topic_management.job_state.completed"),
    failed: t("workspace.unify.topic_management.job_state.failed"),
    stale: t("workspace.unify.topic_management.job_state.stale"),
    incomplete: t("workspace.unify.topic_management.job_state.incomplete"),
    unsupported: t("workspace.unify.topic_management.job_state.unsupported"),
  },
  outcome: {
    queued: "",
    running: "",
    completed: "",
    failed: t("workspace.unify.topic_management.outcome.failed"),
    stale: t("workspace.unify.topic_management.outcome.stale"),
    incomplete: t("workspace.unify.topic_management.outcome.incomplete"),
    unsupported: t("workspace.unify.topic_management.outcome.unsupported"),
  },
});

export const topicAssignmentLabels = (t: TFunction) => ({
  classified: t("workspace.unify.topic_management.assignment_state.classified"),
  unmatched: t("workspace.unify.topic_management.assignment_state.unmatched"),
  pending: t("workspace.unify.topic_management.assignment_state.pending"),
  failed: t("workspace.unify.topic_management.assignment_state.failed"),
  incomplete: t("workspace.unify.topic_management.assignment_state.incomplete"),
  unsupported: t("workspace.unify.topic_management.assignment_state.unsupported"),
  excluded: t("workspace.unify.topic_management.assignment_state.excluded"),
  no_active_taxonomy: t("workspace.unify.topic_management.assignment_state.no_active_taxonomy"),
});

export const topicRunFailure = (t: TFunction, code: TaxonomyRun["error_code"]) => {
  switch (code) {
    case "insufficient_data":
      return t("workspace.unify.taxonomy_failure_insufficient_data");
    case "service_unavailable":
      return t("workspace.unify.taxonomy_failure_service_unavailable");
    case "invalid_output":
      return t("workspace.unify.taxonomy_failure_invalid_output");
    case "internal_error":
      return t("workspace.unify.taxonomy_failure_internal_error");
    default:
      return t("workspace.unify.taxonomy_failure_generation_failed");
  }
};
