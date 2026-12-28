import { type TWorkflowDefinition, isResponseCompletedTrigger } from "@formbricks/workflows";
import type { TWorkflowValidationProblem } from "@/modules/ee/workflows/state/editor";

export const triggerProblemFields = {
  triggerSurveyId: "trigger.config.surveyId",
  triggerExpectedPayload: "trigger.expectedPayload",
} as const;

/** Only a resolved Webhook read can establish whether an editor has set the expected payload (ADR 0052). */
export const checkTriggerSetup = ({
  trigger,
  hasExpectedPayload,
  hasBoundTriggerSurvey,
  isTriggerSurveyRestricted,
}: {
  trigger: TWorkflowDefinition["trigger"];
  hasExpectedPayload?: boolean;
  hasBoundTriggerSurvey: boolean;
  isTriggerSurveyRestricted: boolean;
}): TWorkflowValidationProblem | "pending" | null => {
  if (trigger?.triggerType === "webhook") {
    if (hasExpectedPayload === undefined) return "pending";
    return hasExpectedPayload
      ? null
      : { code: "trigger_expected_payload_missing", field: triggerProblemFields.triggerExpectedPayload };
  }

  // An unresolved survey has no visibility worth reporting. Only Response completed binds a survey.
  if (!isResponseCompletedTrigger(trigger)) return null;
  if (!hasBoundTriggerSurvey) {
    return { code: "trigger_survey_unbound", field: triggerProblemFields.triggerSurveyId };
  }
  if (isTriggerSurveyRestricted) {
    return { code: "trigger_survey_restricted", field: triggerProblemFields.triggerSurveyId };
  }
  return null;
};
