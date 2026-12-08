"use client";

import { useAtomValue } from "jotai";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TWorkflowCreateInviteActionConfig,
  type TWorkflowCreateInviteActionNode,
  type TWorkflowCreateInviteProblem,
  type TWorkflowCreateInviteProblemCode,
  WORKFLOW_INVITE_PREFILL_KEY,
} from "@formbricks/workflows";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { CreateInviteContactCard } from "@/modules/ee/workflows/components/inspector/create-invite-contact-card";
import { CreateInviteEmbeddedDataCard } from "@/modules/ee/workflows/components/inspector/create-invite-embedded-data-card";
import { CreateInviteExpiryCard } from "@/modules/ee/workflows/components/inspector/create-invite-expiry-card";
import { CreateInviteLinkParametersCard } from "@/modules/ee/workflows/components/inspector/create-invite-link-parameters-card";
import { CreateInviteVariablesCard } from "@/modules/ee/workflows/components/inspector/create-invite-variables-card";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import {
  WorkflowFieldError,
  WorkflowFieldLabel,
} from "@/modules/ee/workflows/components/inspector/workflow-field";
import { WorkflowStepNameField } from "@/modules/ee/workflows/components/inspector/workflow-step-name-field";
import { WorkflowSurveySelect } from "@/modules/ee/workflows/components/inspector/workflow-survey-select";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import { useWorkflowVariablePicker } from "@/modules/ee/workflows/components/variable-picker/use-workflow-variable-picker";
import { useWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/components/workflow-email-authoring-context";
import { useCreateInviteSurvey } from "@/modules/ee/workflows/hooks/use-create-invite-survey";
import { useWorkflowSurveyOptions } from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { useWorkflowNodeFieldFocus } from "@/modules/ee/workflows/hooks/use-workflow-node-field-focus";
import {
  getCreateInviteEmbeddedRows,
  getCreateInviteProblemsBySetting,
  toInviteSurveyFacts,
} from "@/modules/ee/workflows/lib/create-invite-panel";
import { isSurveyVisibilityEnabledAtom } from "@/modules/ee/workflows/state/editor";
import { isRestrictedSurveyPick } from "@/modules/survey/visibility/lib/outbound";

interface WorkflowCreateInviteFormProps {
  node: TWorkflowCreateInviteActionNode;
  isEditable: boolean;
  onChange: (next: TWorkflowCreateInviteActionNode) => void;
}

/**
 * The Create invite panel (ADR 0080, ENG-7769 Answer): one card per setting, in the order Survey,
 * Embedded Data, Contact, External reference, Expires, Extra link parameters, then the Variables the step
 * gives later steps. Built like the HTTP request panel: the same cards, selects, `@` fields and Variable
 * picker. What Enable refuses shows on the field it is about, with the same codes the server uses.
 */
export const WorkflowCreateInviteForm = ({
  node,
  isEditable,
  onChange,
}: Readonly<WorkflowCreateInviteFormProps>) => {
  const { t } = useTranslation();
  const params = useParams<{ workspaceId: string }>();
  const authoringContext = useWorkflowEmailAuthoringContext();
  const isContactsEnabled = authoringContext?.isContactsEnabled ?? false;
  const timeZone = authoringContext?.displayTimeZone ?? "UTC";
  const isSurveyVisibilityEnabled = useAtomValue(isSurveyVisibilityEnabledAtom);
  const picker = useWorkflowVariablePicker({ nodeId: node.id });
  const surveyOptions = useWorkflowSurveyOptions(params?.workspaceId ?? "");
  const { config } = node;
  const inviteSurvey = useCreateInviteSurvey(config.surveyId);

  useWorkflowNodeFieldFocus({
    nodeId: node.id,
    resolveElement: (field) =>
      field === "surveyId" ? document.getElementById(`workflow-invite-survey-${node.id}`) : null,
  });

  const updateConfig = (next: Partial<TWorkflowCreateInviteActionConfig>) =>
    onChange({ ...node, config: { ...config, ...next } });
  // When the panel opened: a picked expiry date that is not later than this has passed.
  const [openedAt] = useState(() => new Date());

  const linkSurveys = surveyOptions.options.filter(
    (survey) => survey.type === "link" || survey.id === config.surveyId
  );
  const listedSurvey = surveyOptions.options.find((survey) => survey.id === config.surveyId);
  const facts =
    inviteSurvey.survey && inviteSurvey.survey.id === config.surveyId
      ? toInviteSurveyFacts(
          inviteSurvey.survey,
          Boolean(listedSurvey) && isRestrictedSurveyPick(isSurveyVisibilityEnabled, listedSurvey!, [])
        )
      : null;
  // Before the survey loads nothing is refused but what needs no survey; an unset survey asks for one.
  const problems =
    facts || config.surveyId === ""
      ? getCreateInviteProblemsBySetting(node, facts, { isContactsEnabled, now: openedAt })
      : new Map<string, TWorkflowCreateInviteProblem>();
  const problemText = (configPath: string): string | null => {
    const problem = problems.get(configPath);
    if (!problem || (problem.code === "create_invite_survey_missing" && config.surveyId === "")) return null;
    const name = problem.name ?? "";
    // Literal keys, so the translation scan finds them: the same codes as the server's Enable problems.
    const texts: Record<TWorkflowCreateInviteProblemCode, () => string> = {
      create_invite_survey_missing: () =>
        t("workspace.workflows.create_invite_problem_create_invite_survey_missing"),
      create_invite_survey_not_link: () =>
        t("workspace.workflows.create_invite_problem_create_invite_survey_not_link"),
      create_invite_survey_archived: () =>
        t("workspace.workflows.create_invite_problem_create_invite_survey_archived"),
      create_invite_survey_restricted: () =>
        t("workspace.workflows.create_invite_problem_create_invite_survey_restricted"),
      create_invite_field_unknown: () =>
        t("workspace.workflows.create_invite_problem_create_invite_field_unknown"),
      create_invite_field_locked: () =>
        t("workspace.workflows.create_invite_problem_create_invite_field_locked"),
      create_invite_prefill_question_unknown: () =>
        t("workspace.workflows.create_invite_problem_create_invite_prefill_question_unknown"),
      create_invite_link_parameter_is_field: () =>
        t("workspace.workflows.create_invite_problem_create_invite_link_parameter_is_field", { name }),
      create_invite_expiry_passed: () =>
        t("workspace.workflows.create_invite_problem_create_invite_expiry_passed"),
      create_invite_contacts_not_entitled: () =>
        t("workspace.workflows.create_invite_problem_create_invite_contacts_not_entitled"),
    };
    return texts[problem.code]();
  };

  const surveyError = problemText("surveyId");
  const embedded = facts ? getCreateInviteEmbeddedRows(config, facts) : null;
  const cardProps: TCreateInviteCardProps = {
    node,
    isEditable,
    updateConfig,
    recallSource: picker.recallSource,
    problemText,
  };

  return (
    <div className="flex flex-col gap-3">
      <WorkflowStepNameField node={node} isEditable={isEditable} onChange={onChange} />
      <InspectorCard
        title={
          <WorkflowFieldLabel
            htmlFor={`workflow-invite-survey-${node.id}`}
            isRequired
            isInvalid={Boolean(surveyError)}>
            {t("workspace.workflows.create_invite_survey")}
          </WorkflowFieldLabel>
        }
        description={t("workspace.workflows.create_invite_survey_description")}>
        <WorkflowSurveySelect
          id={`workflow-invite-survey-${node.id}`}
          value={config.surveyId}
          surveys={linkSurveys}
          isLoading={surveyOptions.isLoading}
          disabled={!isEditable}
          isInvalid={Boolean(surveyError)}
          errorId={`workflow-invite-survey-${node.id}-error`}
          placeholder={t("workspace.workflows.create_invite_survey_placeholder")}
          emptyText={t("workspace.workflows.create_invite_survey_empty")}
          onValueChange={(surveyId) =>
            // Fields and questions belong to the previous survey.
            updateConfig({
              surveyId,
              embeddedData: [],
              linkParameters: config.linkParameters.filter(
                (parameter) => parameter.key !== WORKFLOW_INVITE_PREFILL_KEY
              ),
            })
          }
        />
        {surveyError ? (
          <WorkflowFieldError id={`workflow-invite-survey-${node.id}-error`}>
            {surveyError}
          </WorkflowFieldError>
        ) : null}
      </InspectorCard>
      {embedded ? <CreateInviteEmbeddedDataCard {...cardProps} embedded={embedded} /> : null}
      <CreateInviteContactCard {...cardProps} isContactsEnabled={isContactsEnabled} />

      <InspectorCard
        title={t("workspace.workflows.create_invite_external_reference")}
        info={{
          label: t("workspace.workflows.create_invite_external_reference_about"),
          content: t("workspace.workflows.create_invite_external_reference_footer"),
        }}
        description={t("workspace.workflows.create_invite_external_reference_description")}>
        <WorkflowVariableInput
          value={config.externalReference}
          disabled={!isEditable}
          placeholder={t("workspace.workflows.create_invite_value_placeholder")}
          aria-label={t("workspace.workflows.create_invite_external_reference")}
          recallSource={picker.recallSource}
          onChange={(externalReference) => updateConfig({ externalReference })}
        />
      </InspectorCard>

      <CreateInviteExpiryCard {...cardProps} timeZone={timeZone} />
      <CreateInviteLinkParametersCard
        {...cardProps}
        questionIds={facts?.questionIds ?? []}
        questionLabels={inviteSurvey.questionLabels}
      />
      <CreateInviteVariablesCard nodeId={node.id} recallSource={picker.recallSource} />
      {picker.pickerElement}
    </div>
  );
};
