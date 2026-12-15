import type { TWorkflowTestProblem } from "../contracts/resources";
import { WORKFLOW_ACTIONS } from "../types/actions";
import { checkCreateInviteStepSurvey } from "../types/actions/create-invite-survey-check";
import type { TWorkflowExecutableDefinition } from "../types/document";
import type { WorkflowApiContext } from "./context";

/**
 * The Enable checks of Create invite steps that need their surveys and the contacts licence (spec 5.3,
 * "What stops enabling"), shared by `enable` (refuses) and `testWorkflow` (reports). The surveys are
 * looked up once for the whole definition, and not at all when no step makes an invite. Each problem
 * names the step and the setting: its field is the setting's path, its message starts with the step.
 */
export const checkWorkflowCreateInviteSteps = async (
  definition: TWorkflowExecutableDefinition,
  workspaceId: string,
  ctx: Pick<WorkflowApiContext, "loadCreateInviteChecks">,
  now: Date = new Date()
): Promise<TWorkflowTestProblem[]> => {
  const steps = definition.nodes.flatMap((node, index) =>
    node.type === "action" && node.actionType === WORKFLOW_ACTIONS.CREATE_INVITE ? [{ node, index }] : []
  );
  if (steps.length === 0) return [];

  const surveyIds = [...new Set(steps.map(({ node }) => node.config.surveyId).filter((id) => id !== ""))];
  const { surveys, isContactsEnabled } = await ctx.loadCreateInviteChecks({ workspaceId, surveyIds });
  const surveyById = new Map(surveys.map((survey) => [survey.surveyId, survey]));

  return steps.flatMap(({ node, index }) =>
    checkCreateInviteStepSurvey(node, surveyById.get(node.config.surveyId) ?? null, {
      isContactsEnabled,
      now,
    }).map((problem) => ({
      code: problem.code,
      field: `definition.nodes.${index.toString()}.config.${problem.configPath}`,
      message: `Step ${node.label ?? node.id}: ${problem.message}`,
    }))
  );
};
