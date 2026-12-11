import "server-only";
import type { TWorkflowStepType } from "@formbricks/workflows";
import { getSurveyInviteTokens } from "@/modules/survey-invites/lib/service";
import { collectRunInviteTokens, maskInviteTokens, restoreInviteLinks } from "./invite-links";
import type { WorkflowStepExecution, WorkflowStepExecutor, WorkflowStepOutcome } from "./steps/types";

/** The step that uses the link of a Create invite step whose invite was deleted before a retried job got to it. */
export const getMissingInviteLinkError = (stepId: string): string =>
  `The invite made by step ${stepId} no longer exists, so its link can't be used. This step was not run.`;

/**
 * Runs one step so that nothing it records holds an invite link (ADR 0081), whatever its type, future
 * ones included. Before it runs, the Create invite links its settings insert are rebuilt from their
 * invites when the run doesn't hold them (a retried job); a deleted invite fails the step for good.
 * What the step saves on the way (a "Don't wait" request) and its outcome's output and error have every
 * token of the run masked; a saved record that had any also keeps `maskedInviteIds`, the invites in the
 * order their tokens were masked, so the job that sends it can put the links back.
 */
export const executeStepWithInviteLinks = async (
  executor: WorkflowStepExecutor<TWorkflowStepType>,
  execution: WorkflowStepExecution<TWorkflowStepType>
): Promise<WorkflowStepOutcome> => {
  const { node, context, environment } = execution;
  const missing = await restoreInviteLinks(node.config, context, (inviteIds) =>
    getSurveyInviteTokens(environment.workspaceId, inviteIds)
  );
  if (missing.length > 0) {
    return { status: "failed", error: getMissingInviteLinkError(missing[0]), output: {}, retryable: false };
  }

  const invites = collectRunInviteTokens(context);
  const outcome = await executor.execute({
    ...execution,
    saveOutput: async (saved) => {
      const masked = maskInviteTokens(saved, invites);
      await execution.saveOutput(
        masked.maskedInviteIds.length > 0
          ? { ...masked.value, maskedInviteIds: masked.maskedInviteIds }
          : masked.value
      );
    },
  });
  if (invites.length === 0) return outcome;
  return {
    ...outcome,
    output: maskInviteTokens(outcome.output, invites).value,
    error: outcome.error === null ? null : maskInviteTokens(outcome.error, invites).value,
  };
};
