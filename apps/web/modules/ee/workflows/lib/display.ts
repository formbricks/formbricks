import type { TFunction } from "i18next";
import {
  type TWorkflowDefinition,
  type TWorkflowRunLogStatus,
  type TWorkflowRunStatus,
  type TWorkflowRunSummary,
  type TWorkflowTriggerType,
  getBlankSendEmailContentFields,
} from "@formbricks/workflows";
import { getNodeRegistryEntry } from "@/modules/ee/workflows/lib/node-registry";
import {
  type TWorkflowNodeFieldFocusRequest,
  type TWorkflowValidationProblem,
  WORKFLOW_STEP_PANEL_FIELD,
  getEmailBodyProblem,
  workflowProblemFields,
} from "@/modules/ee/workflows/state/editor";
import type { TStatusBadge } from "@/modules/ui/components/survey-status-indicator";

// A workflow's own status (draft, enabled, disabled, archived) is drawn by the shared `StatusBadge`. Its runs
// and their steps are another kind of status: what happened when it ran. They read as outcomes (Completed,
// Failed, Running, Skipped), need red for a failure and a mark before the word, and colour the status dots
// in the Runs panels, so they keep their own map here.

/** The colours a run's status badge, and the status dot that restates it, come in: the shared ones and red. */
export type TBadgeType = TStatusBadge["type"] | "error";

interface TRunStatusBadge extends Omit<TStatusBadge, "type"> {
  type: TBadgeType;
  /**
   * A mark before the label: a green check, two for a completed run and one for a step that succeeded,
   * or a skip icon for a firing that started no run.
   */
  tick?: "single" | "double" | "skip";
}

export const getWorkflowRunStatusBadge = (status: TWorkflowRunStatus, t: TFunction): TRunStatusBadge => {
  switch (status) {
    case "completed":
      return { label: t("common.completed"), type: "success", tick: "double" };
    case "failed":
      return { label: t("common.failed"), type: "error" };
    case "running":
      return { label: t("common.running"), type: "warning" };
    case "canceled":
      return { label: t("common.canceled"), type: "gray" };
    case "skipped":
      return { label: t("common.skipped"), type: "gray", tick: "skip" };
    case "queued":
    default:
      return { label: t("common.queued"), type: "gray" };
  }
};

/**
 * Why a queued run has not started, as the Runs list (`short`) and run detail (`long`) say it. Only a
 * run waiting behind its organization's cap has a reason (ADR 0087).
 */
export const getWorkflowRunQueuedReasonText = (
  queuedReason: TWorkflowRunSummary["queuedReason"],
  length: "short" | "long",
  t: TFunction
): string | null => {
  if (queuedReason !== "organization_concurrency_limit") return null;
  return length === "short"
    ? t("workspace.workflows.run_waiting_for_slot")
    : t("workspace.workflows.run_waiting_for_slot_detail");
};

export const getWorkflowRunLogStatusBadge = (
  status: TWorkflowRunLogStatus,
  t: TFunction
): TRunStatusBadge => {
  switch (status) {
    case "succeeded":
      return { label: t("common.succeeded"), type: "success", tick: "single" };
    case "failed":
      return { label: t("common.failed"), type: "error" };
    case "running":
      return { label: t("common.running"), type: "warning" };
    case "skipped":
      return { label: t("common.skipped"), type: "gray" };
    case "pending":
      return { label: t("common.pending"), type: "gray" };
  }

  // Exhaustive: a new TWorkflowRunLogStatus from the contract fails to compile here
  // instead of being silently mislabeled as "pending".
  const exhaustiveCheck: never = status;
  return exhaustiveCheck;
};

export const getWorkflowTriggerTypeLabel = (triggerType: TWorkflowTriggerType, t: TFunction): string => {
  const labels: Record<TWorkflowTriggerType, string> = {
    "response.completed": t("common.response_completed"),
    webhook: t("common.webhook"),
    schedule: t("workspace.workflows.trigger_type_schedule"),
  };

  return labels[triggerType];
};

const NODE_FIELD_PATTERN = /^nodes\.(\d+)(?:\.|$)/;

/**
 * Human-readable location for a validation problem, shown under its message in the problems
 * dialog: the display title of the step or trigger the problem's `field` points into (the same
 * title the canvas card shows — a user-authored label or the localized node-type name). Null for
 * whole-flow problems (missing/unconnected trigger, broken flow shape) and any field that does
 * not resolve to a concrete node — raw machine paths are never shown.
 */
export const getWorkflowValidationProblemLocation = (
  problem: TWorkflowValidationProblem,
  definition: TWorkflowDefinition | null,
  t: TFunction
): string | null => {
  if (!definition) return null;

  const nodeMatch = NODE_FIELD_PATTERN.exec(problem.field);
  if (nodeMatch) {
    const node = definition.nodes[Number(nodeMatch[1])];
    if (!node) return null;
    return getNodeRegistryEntry(node).title(node, t);
  }

  // Only fields inside the trigger's config locate an existing node; the bare "trigger" field
  // (= trigger_missing) has nothing on the canvas to point at.
  if (problem.field.startsWith("trigger.") && definition.trigger) {
    return getNodeRegistryEntry(definition.trigger).title(definition.trigger, t);
  }

  return null;
};

// Which trigger config path maps to which control in the trigger form. Keyed off the shared
// builders, so a renamed path is a compile error here rather than a jump that silently stops
// resolving at runtime.
const TRIGGER_CONFIG_FIELD_TARGETS: Record<string, string> = {
  [workflowProblemFields.triggerSurveyId]: "surveyId",
  [workflowProblemFields.triggerEndingCardIds]: "endingCardIds",
  [workflowProblemFields.triggerScheduleDays]: "schedule.days",
};

/**
 * The field an unfinished step's problem lands on: the email step's first blank required field (or
 * its body, when a link or a fixed body's Variable is refused there), an
 * HTTP request's URL while it has none, otherwise the step's panel itself (an If/else or Switch
 * condition, or a field the step can't name), which opens with nothing focused.
 */
const getStepProblemField = (node: TWorkflowDefinition["nodes"][number]): string => {
  if (node.type === "action" && node.actionType === "send_email") {
    const blankField = getBlankSendEmailContentFields(node.config)[0];
    if (blankField) return blankField;
    return getEmailBodyProblem(node.config) ? "body" : WORKFLOW_STEP_PANEL_FIELD;
  }
  if (node.type === "action" && node.actionType === "http_request" && !node.config.url.trim()) {
    return "url";
  }
  if (node.type === "action" && node.actionType === "create_invite" && !node.config.surveyId) {
    return "surveyId";
  }
  return WORKFLOW_STEP_PANEL_FIELD;
};

/**
 * The config field a validation problem should send the user to, or null when the problem has no
 * single field to fix (a missing trigger, a broken flow shape, an unnamed workflow — those are
 * fixed on the canvas or in the page title, not in a config form).
 *
 * `step_incomplete` deliberately carries a step-level field (`nodes.N.config`) so the problem count
 * matches the one unfinished step the user perceives; the specific field is resolved here instead,
 * as the first still-blank required one in form order.
 */
export const getWorkflowValidationProblemFocusTarget = (
  problem: TWorkflowValidationProblem,
  definition: TWorkflowDefinition | null
): TWorkflowNodeFieldFocusRequest | null => {
  if (!definition) return null;

  // Only the exact step-level path `step_incomplete` reports at resolves to a content field. A
  // problem elsewhere on an action node (a shape issue at `nodes.N.label`, an unsupported
  // `nodes.N.type`) must not land the user on a field its message never mentioned.
  const nodeIndex = workflowProblemFields.parseNodeConfigIndex(problem.field);
  if (nodeIndex !== null) {
    const node = definition.nodes[nodeIndex];
    return node ? { nodeId: node.id, field: getStepProblemField(node) } : null;
  }

  // A stale ending is a problem with the endings list, not with the survey itself — sending it to
  // the survey picker would imply the wrong fix.
  const triggerField = TRIGGER_CONFIG_FIELD_TARGETS[problem.field];
  if (triggerField && definition.trigger) {
    return { nodeId: definition.trigger.id, field: triggerField };
  }

  return null;
};
