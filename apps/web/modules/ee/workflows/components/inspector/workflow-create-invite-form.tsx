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
import { CreateInviteLinkCard } from "@/modules/ee/workflows/components/inspector/create-invite-link-card";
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
import {
  useCreateInviteLinks,
  useCreateInviteSurvey,
} from "@/modules/ee/workflows/hooks/use-create-invite-survey";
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
 * The Create invite panel (ADR 0080, ENG-7769 Answer): one card per setting, in the order Survey, Link,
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
  const { config } = node;
  const inviteSurvey = useCreateInviteSurvey(config.surveyId);
  const inviteLinks = useCreateInviteLinks(config.surveyId);

  const [showMissingSurvey, setShowMissingSurvey] = useState(false);
  useWorkflowNodeFieldFocus({
    nodeId: node.id,
    onRequest: (field) => {
      if (field === "surveyId") setShowMissingSurvey(true);
    },
    resolveElement: (field) => {
      if (field === "surveyId") return document.getElementById(`workflow-invite-survey-${node.id}`);
      if (field === "distributionId") return document.getElementById(`workflow-invite-link-${node.id}`);
      return null;
    },
  });

  const updateConfig = (next: Partial<TWorkflowCreateInviteActionConfig>) =>
    onChange({ ...node, config: { ...config, ...next } });
  // When the panel opened: a picked expiry date that is not later than this has passed.
  const [openedAt] = useState(() => new Date());

  const facts =
    inviteSurvey.survey && inviteSurvey.survey.id === config.surveyId
      ? toInviteSurveyFacts(
          inviteSurvey.survey,
          isRestrictedSurveyPick(isSurveyVisibilityEnabled, inviteSurvey.survey, []),
          inviteLinks.links
        )
      : null;
  // Before the survey loads nothing is refused but what needs no survey; an unset survey asks for one, and
  // one that is gone is missing, with the other checks that need no survey.
  const problems =
    facts || config.surveyId === "" || inviteSurvey.isGone
      ? getCreateInviteProblemsBySetting(node, facts, { isContactsEnabled, now: openedAt })
      : new Map<string, TWorkflowCreateInviteProblem>();
  const problemText = (configPath: string): string | null => {
    const problem = problems.get(configPath);
    // An empty Link is a setting not made yet, not a mistake: the label marks it required.
    if (!problem || problem.code === "create_invite_distribution_missing") return null;
    if (problem.code === "create_invite_survey_missing" && config.surveyId === "") {
      return showMissingSurvey
        ? t("workspace.workflows.validation_problem_create_invite_survey_missing")
        : null;
    }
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
      create_invite_distribution_missing: () =>
        t("workspace.workflows.create_invite_problem_create_invite_distribution_missing"),
      create_invite_distribution_unknown: () =>
        t("workspace.workflows.create_invite_problem_create_invite_distribution_unknown"),
      create_invite_distribution_archived: () =>
        t("workspace.workflows.create_invite_problem_create_invite_distribution_archived"),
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
          workspaceId={params?.workspaceId ?? ""}
          linkOnly
          disabled={!isEditable}
          isInvalid={Boolean(surveyError)}
          errorId={`workflow-invite-survey-${node.id}-error`}
          placeholder={t("workspace.workflows.create_invite_survey_placeholder")}
          emptyText={t("workspace.workflows.create_invite_survey_empty")}
          onValueChange={(surveyId) =>
            // Its Link, fields and questions belong to the previous survey.
            updateConfig({
              surveyId,
              distributionId: "",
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
      <CreateInviteLinkCard
        node={node}
        isEditable={isEditable}
        updateConfig={updateConfig}
        problemText={problemText}
        links={inviteLinks.links}
        isLoading={inviteLinks.isLoading}
      />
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
      <CreateInviteVariablesCard node={node} />
      {picker.pickerElement}
    </div>
  );
};
