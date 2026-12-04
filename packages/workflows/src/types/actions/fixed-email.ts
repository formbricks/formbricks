import { getWorkflowEmailInviteLinkStepIds, getWorkflowInviteLinkStepId } from "../../variables/email-body";
import { findWorkflowRecallTokens } from "../../variables/insert";
import { type TWorkflowVariableSource, parseWorkflowVariablePath } from "../../variables/paths";
import type { TWorkflowStepNode } from "../steps";
import { isVariableEmailRecipient } from "./send-email";

/**
 * A fixed email (ENG-7169, ADR 0057, ADR 0082): a Send email whose recipient comes from a Variable.
 * Whoever controls that Variable (the caller of a Webhook Secret URL) picks who gets the email, so they
 * must pick nothing of what it says. Its body may insert a Create invite step's link and nothing else,
 * and that step's link parameters take the trigger's own Variables and fixed text only. Shared by the
 * Enable checks and the editor's problem list.
 */

/**
 * The trigger's own Variables: what the run started with, as opposed to a step's output. The Schedule
 * trigger's `schedule.` joins this list.
 */
export const WORKFLOW_TRIGGER_OWN_VARIABLE_SOURCES: ReadonlySet<TWorkflowVariableSource> = new Set([
  "payload",
  "response",
]);

const RECALL_TOKEN_START = "#recall:";
const countRecallTokens = (text: string): number => text.split(RECALL_TOKEN_START).length - 1;

/** Whether a body inserts nothing but Create invite links: no other Variable and no survey answer. */
export const insertsOnlyWorkflowInviteLinks = (body: string): boolean => {
  const tokens = findWorkflowRecallTokens(body);
  return (
    countRecallTokens(body) === tokens.length &&
    tokens.every((token) => getWorkflowInviteLinkStepId(token.path) !== null)
  );
};

/** Whether a text's Variables are all the trigger's own (fixed text has none). */
export const insertsOnlyWorkflowTriggerOwnVariables = (text: string): boolean =>
  findWorkflowRecallTokens(text).every((token) => {
    const parsed = parseWorkflowVariablePath(token.path);
    return !parsed.ok || WORKFLOW_TRIGGER_OWN_VARIABLE_SOURCES.has(parsed.source);
  });

/** The first fixed email whose body inserts the link of Create invite step `stepId`, if any. */
export const findWorkflowFixedEmailWithInviteLink = (
  steps: Iterable<TWorkflowStepNode>,
  stepId: string
): TWorkflowStepNode | undefined => {
  for (const step of steps) {
    if (step.type !== "action" || step.actionType !== "send_email") continue;
    if (!isVariableEmailRecipient(step.config.to)) continue;
    if (getWorkflowEmailInviteLinkStepIds(step.config.body).has(stepId)) return step;
  }
  return undefined;
};
