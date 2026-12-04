"use client";

import { useAtomValue } from "jotai";
import { ArrowLeftIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type TWorkflowCreateInviteActionConfig,
  type TWorkflowCreateInviteActionNode,
  type TWorkflowCreateInviteProblem,
  type TWorkflowCreateInviteProblemCode,
  type TWorkflowInviteLinkParameter,
  WORKFLOW_CREATE_INVITE_LIMITS,
  WORKFLOW_INVITE_PREFILL_KEY,
  findWorkflowFixedEmailWithInviteLink,
  insertsOnlyWorkflowTriggerOwnVariables,
} from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import {
  WorkflowFieldError,
  WorkflowFieldLabel,
} from "@/modules/ee/workflows/components/inspector/workflow-field";
import { WorkflowStepNameField } from "@/modules/ee/workflows/components/inspector/workflow-step-name-field";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import { useWorkflowVariablePicker } from "@/modules/ee/workflows/components/variable-picker/use-workflow-variable-picker";
import { useWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/components/workflow-email-authoring-context";
import { useCreateInviteSurvey } from "@/modules/ee/workflows/hooks/use-create-invite-survey";
import { useStableRowKeys } from "@/modules/ee/workflows/hooks/use-stable-row-keys";
import { useWorkflowSurveyOptions } from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { useWorkflowNodeFieldFocus } from "@/modules/ee/workflows/hooks/use-workflow-node-field-focus";
import {
  changeLinkParameterKey,
  createLinkParameterRow,
  fromExpiryPickerValue,
  getAvailableLinkParameterKeys,
  getCreateInviteEmbeddedRows,
  getCreateInviteProblemsBySetting,
  setCreateInviteEmbeddedValue,
  toExpiryPickerValue,
  toInviteSurveyFacts,
} from "@/modules/ee/workflows/lib/create-invite-panel";
import {
  getCreateInviteVariables,
  toWorkflowVariableToken,
} from "@/modules/ee/workflows/lib/variable-picker";
import { isSurveyVisibilityEnabledAtom, workflowDefinitionAtom } from "@/modules/ee/workflows/state/editor";
import { RestrictedSurveyHint } from "@/modules/survey/visibility/components/restricted-survey-hint";
import { isRestrictedSurveyPick } from "@/modules/survey/visibility/lib/outbound";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

interface WorkflowCreateInviteFormProps {
  node: TWorkflowCreateInviteActionNode;
  isEditable: boolean;
  onChange: (next: TWorkflowCreateInviteActionNode) => void;
}

type TContactChoice = "none" | "id" | "email" | "userId";
type TExpiryChoice = "never" | "afterDays" | "onDate";

const DEFAULT_EXPIRY_DAYS = 14;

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
  // A fixed email that sends this step's link makes its link parameters take the trigger's own
  // Variables and fixed text only (ADR 0082): their picker offers only those, and says why.
  const definition = useAtomValue(workflowDefinitionAtom);
  const fixedEmail = definition ? findWorkflowFixedEmailWithInviteLink(definition.nodes, node.id) : undefined;
  const parameterPicker = useWorkflowVariablePicker({
    nodeId: node.id,
    restrictTo: fixedEmail ? "triggerOwn" : undefined,
  });
  const surveyOptions = useWorkflowSurveyOptions(params?.workspaceId ?? "");
  const { config } = node;
  const inviteSurvey = useCreateInviteSurvey(config.surveyId);
  const parameterRowKeys = useStableRowKeys(config.linkParameters.length);

  useWorkflowNodeFieldFocus({
    nodeId: node.id,
    resolveElement: (field) =>
      field === "surveyId" ? document.getElementById(`workflow-invite-survey-${node.id}`) : null,
  });

  const updateConfig = (next: Partial<TWorkflowCreateInviteActionConfig>) =>
    onChange({ ...node, config: { ...config, ...next } });
  const setParameter = (index: number, next: TWorkflowInviteLinkParameter) =>
    updateConfig({
      linkParameters: config.linkParameters.map((current, i) => (i === index ? next : current)),
    });
  const removeParameter = (index: number) => {
    parameterRowKeys.remove(index);
    updateConfig({ linkParameters: config.linkParameters.filter((_, i) => i !== index) });
  };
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
  const contactChoice: TContactChoice = config.contact?.by ?? "none";
  const expiryChoice: TExpiryChoice = config.expiry.type === "fromVariable" ? "onDate" : config.expiry.type;
  const embedded = facts ? getCreateInviteEmbeddedRows(config, facts) : null;
  const questionIds = facts?.questionIds ?? [];
  const questionLabel = (id: string) => inviteSurvey.questionLabels[id] ?? id;

  const renderSurveyCard = () => (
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
      <Select
        value={config.surveyId || undefined}
        disabled={!isEditable || surveyOptions.isLoading}
        onValueChange={(surveyId) =>
          // Fields and questions belong to the previous survey.
          updateConfig({
            surveyId,
            embeddedData: [],
            linkParameters: config.linkParameters.filter(
              (parameter) => parameter.key !== WORKFLOW_INVITE_PREFILL_KEY
            ),
          })
        }>
        <SelectTrigger
          id={`workflow-invite-survey-${node.id}`}
          aria-invalid={Boolean(surveyError)}
          className={cn("h-10 bg-white", surveyError && "border-red-500")}>
          <SelectValue placeholder={t("workspace.workflows.create_invite_survey_placeholder")} />
        </SelectTrigger>
        <SelectContent>
          {linkSurveys.length === 0 ? (
            <div className="px-3 py-2 text-sm text-slate-500">
              {surveyOptions.isLoading
                ? t("common.loading")
                : t("workspace.workflows.create_invite_survey_empty")}
            </div>
          ) : (
            linkSurveys.map((survey) => {
              const isRestrictedPick = isRestrictedSurveyPick(isSurveyVisibilityEnabled, survey, [
                config.surveyId,
              ]);
              return (
                <SelectItem key={survey.id} value={survey.id} disabled={isRestrictedPick}>
                  <span className="flex items-center gap-x-2">
                    {survey.name}
                    {isRestrictedPick && <RestrictedSurveyHint kind="restricted" />}
                  </span>
                </SelectItem>
              );
            })
          )}
        </SelectContent>
      </Select>
      {surveyError ? (
        <WorkflowFieldError id={`workflow-invite-survey-${node.id}-error`}>{surveyError}</WorkflowFieldError>
      ) : null}
    </InspectorCard>
  );

  const renderEmbeddedDataCard = () => {
    if (!embedded) return null;
    const footer = [
      t("workspace.workflows.create_invite_embedded_data_footer"),
      embedded.hiddenCount > 0
        ? t("workspace.workflows.create_invite_embedded_data_hidden", { count: embedded.hiddenCount })
        : null,
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <InspectorCard
        title={t("workspace.workflows.create_invite_embedded_data")}
        description={t("workspace.workflows.create_invite_embedded_data_description")}
        footer={footer}>
        {embedded.rows.length === 0 ? (
          <p className="text-sm text-slate-500">
            {t("workspace.workflows.create_invite_embedded_data_none")}
          </p>
        ) : (
          embedded.rows.map((row) => {
            const error =
              row.index === null ? null : problemText(`embeddedData.${row.index.toString()}.field`);
            return (
              <div key={row.field} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "w-32 shrink-0 truncate rounded-md bg-slate-100 px-2 py-2 font-mono text-xs",
                      error ? "text-red-700" : "text-slate-700"
                    )}
                    title={row.field}>
                    {row.field}
                  </span>
                  <ArrowLeftIcon className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
                  <WorkflowVariableInput
                    value={row.value}
                    disabled={!isEditable}
                    isInvalid={Boolean(error)}
                    placeholder={t("workspace.workflows.create_invite_value_placeholder")}
                    aria-label={t("workspace.workflows.create_invite_embedded_data_value", {
                      field: row.field,
                    })}
                    className="min-w-0 flex-1"
                    recallSource={picker.recallSource}
                    onChange={(value) =>
                      updateConfig({
                        embeddedData: setCreateInviteEmbeddedValue(config.embeddedData, row.field, value),
                      })
                    }
                  />
                </div>
                {error ? (
                  <WorkflowFieldError id={`workflow-invite-ed-${row.field}-error`}>
                    {error}
                  </WorkflowFieldError>
                ) : null}
              </div>
            );
          })
        )}
      </InspectorCard>
    );
  };

  const renderContactCard = () => {
    if (!isContactsEnabled) {
      // A step saved with a contact while the licence was on (ADR 0076): Enable refuses it until it goes.
      if (!config.contact) return null;
      return (
        <Alert variant="warning" size="small">
          <AlertDescription>{t("workspace.workflows.create_invite_contact_not_licensed")}</AlertDescription>
          {isEditable ? (
            <AlertButton onClick={() => updateConfig({ contact: null, onContactNotFound: "reject" })}>
              {t("workspace.workflows.create_invite_remove_contact")}
            </AlertButton>
          ) : null}
        </Alert>
      );
    }
    const contact = config.contact;
    return (
      <InspectorCard
        title={t("workspace.workflows.create_invite_contact")}
        description={t("workspace.workflows.create_invite_contact_description")}>
        <div className="flex items-start gap-2">
          <Select
            value={contactChoice}
            disabled={!isEditable}
            onValueChange={(choice) =>
              updateConfig({
                contact:
                  choice === "none"
                    ? null
                    : { by: choice as Exclude<TContactChoice, "none">, value: contact?.value ?? "" },
              })
            }>
            <SelectTrigger
              className="h-10 w-36 shrink-0 bg-white"
              aria-label={t("workspace.workflows.create_invite_contact")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("workspace.workflows.create_invite_contact_none")}</SelectItem>
              <SelectItem value="id">{t("workspace.workflows.create_invite_contact_id")}</SelectItem>
              <SelectItem value="email">{t("common.email")}</SelectItem>
              <SelectItem value="userId">{t("workspace.workflows.create_invite_contact_user_id")}</SelectItem>
            </SelectContent>
          </Select>
          {contact ? (
            <WorkflowVariableInput
              value={contact.value}
              disabled={!isEditable}
              placeholder={t("workspace.workflows.create_invite_contact_placeholder")}
              aria-label={t("workspace.workflows.create_invite_contact_value")}
              className="min-w-0 flex-1"
              recallSource={picker.recallSource}
              onChange={(value) => updateConfig({ contact: { ...contact, value } })}
            />
          ) : null}
        </div>
        {contact ? (
          <div className="flex items-start justify-between gap-3 rounded-md border border-slate-200 p-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label
                htmlFor={`workflow-invite-anyway-${node.id}`}
                className="text-sm font-medium text-slate-800">
                {t("workspace.workflows.create_invite_contact_anyway")}
              </Label>
              <span className="text-xs text-slate-500">
                {config.onContactNotFound === "createWithoutContact"
                  ? t("workspace.workflows.create_invite_contact_anyway_on")
                  : t("workspace.workflows.create_invite_contact_anyway_off")}
              </span>
            </div>
            <Switch
              id={`workflow-invite-anyway-${node.id}`}
              checked={config.onContactNotFound === "createWithoutContact"}
              disabled={!isEditable}
              onCheckedChange={(checked) =>
                updateConfig({ onContactNotFound: checked ? "createWithoutContact" : "reject" })
              }
            />
          </div>
        ) : null}
      </InspectorCard>
    );
  };

  const renderExpiry = () => {
    const { expiry } = config;
    if (expiry.type === "afterDays") {
      return (
        <div className="flex items-center gap-2">
          <Input
            type="number"
            min={WORKFLOW_CREATE_INVITE_LIMITS.minExpiryDays}
            max={WORKFLOW_CREATE_INVITE_LIMITS.maxExpiryDays}
            value={expiry.days}
            disabled={!isEditable}
            aria-label={t("workspace.workflows.create_invite_expires_days")}
            className="w-24"
            onChange={(event) => {
              const days = Math.round(Number(event.target.value));
              if (!Number.isFinite(days)) return;
              const clamped = Math.min(
                WORKFLOW_CREATE_INVITE_LIMITS.maxExpiryDays,
                Math.max(WORKFLOW_CREATE_INVITE_LIMITS.minExpiryDays, days)
              );
              updateConfig({ expiry: { type: "afterDays", days: clamped } });
            }}
          />
          <span className="text-sm text-slate-700">
            {t("workspace.workflows.create_invite_expires_days_after")}
          </span>
        </div>
      );
    }
    if (expiry.type !== "onDate" && expiry.type !== "fromVariable") return null;
    const dateError = problemText("expiry.date");
    return (
      <>
        <TabToggle
          id={`workflow-invite-expiry-mode-${node.id}`}
          value={expiry.type}
          disabled={!isEditable}
          options={[
            { value: "onDate", label: t("workspace.workflows.create_invite_expires_pick") },
            { value: "fromVariable", label: t("workspace.workflows.create_invite_expires_variable") },
          ]}
          onChange={(mode) =>
            updateConfig({
              expiry:
                mode === "onDate"
                  ? {
                      type: "onDate",
                      date: new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86_400_000).toISOString(),
                    }
                  : { type: "fromVariable", value: "" },
            })
          }
        />
        {expiry.type === "onDate" ? (
          <>
            <Input
              type="datetime-local"
              value={toExpiryPickerValue(expiry.date, timeZone)}
              disabled={!isEditable}
              isInvalid={Boolean(dateError)}
              aria-label={t("workspace.workflows.create_invite_expires_pick")}
              onChange={(event) => {
                const date = fromExpiryPickerValue(event.target.value, timeZone);
                if (date) updateConfig({ expiry: { type: "onDate", date } });
              }}
            />
            {dateError ? (
              <WorkflowFieldError id={`workflow-invite-date-${node.id}-error`}>
                {dateError}
              </WorkflowFieldError>
            ) : null}
            <p className="text-xs text-slate-500">
              {t("workspace.workflows.create_invite_expires_time_zone", { timeZone })}
            </p>
          </>
        ) : (
          <>
            <WorkflowVariableInput
              value={expiry.value}
              disabled={!isEditable}
              placeholder={t("workspace.workflows.create_invite_expires_variable_placeholder")}
              aria-label={t("workspace.workflows.create_invite_expires_variable")}
              recallSource={picker.recallSource}
              onChange={(value) => updateConfig({ expiry: { type: "fromVariable", value } })}
            />
            <p className="text-xs text-slate-500">
              {t("workspace.workflows.create_invite_expires_variable_help")}
            </p>
          </>
        )}
      </>
    );
  };

  const linkParameterLabel = (key: string): string =>
    key === WORKFLOW_INVITE_PREFILL_KEY ? t("workspace.workflows.create_invite_parameter_prefill") : key;

  const renderLinkParametersCard = () => (
    <InspectorCard
      title={t("workspace.workflows.create_invite_link_parameters")}
      description={t("workspace.workflows.create_invite_link_parameters_description")}
      footer={t("workspace.workflows.create_invite_link_parameters_footer")}>
      {fixedEmail ? (
        <p className="text-xs text-slate-500">
          {t("workspace.workflows.create_invite_link_parameters_fixed_email", {
            step: fixedEmail.label ?? t("workspace.workflows.send_email"),
          })}
        </p>
      ) : null}
      {config.linkParameters.map((parameter, index) => {
        const readsStepOutput = fixedEmail && !insertsOnlyWorkflowTriggerOwnVariables(parameter.value);
        const error =
          problemText(`linkParameters.${index.toString()}.key`) ??
          problemText(`linkParameters.${index.toString()}.questionId`) ??
          (readsStepOutput
            ? t("workspace.workflows.validation_problem_create_invite_fixed_email_link_parameter")
            : null);
        return (
          <div key={parameterRowKeys.keys[index]} className="flex flex-col gap-1">
            <div className="flex items-start gap-2">
              <Select
                value={parameter.key}
                disabled={!isEditable}
                onValueChange={(key) =>
                  setParameter(index, changeLinkParameterKey(config.linkParameters, index, key, questionIds))
                }>
                <SelectTrigger
                  className="h-10 w-36 shrink-0 bg-white"
                  aria-label={t("workspace.workflows.create_invite_parameter_key")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {getAvailableLinkParameterKeys(config.linkParameters, index).map((key) => (
                    <SelectItem key={key} value={key}>
                      {linkParameterLabel(key)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                {parameter.key === WORKFLOW_INVITE_PREFILL_KEY ? (
                  <Select
                    value={parameter.questionId}
                    disabled={!isEditable}
                    onValueChange={(questionId) => setParameter(index, { ...parameter, questionId })}>
                    <SelectTrigger
                      className={cn("h-10 bg-white", error && "border-red-500")}
                      aria-label={t("workspace.workflows.create_invite_parameter_question")}>
                      <SelectValue>{questionLabel(parameter.questionId)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {questionIds.map((questionId) => (
                        <SelectItem key={questionId} value={questionId}>
                          {questionLabel(questionId)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                <WorkflowVariableInput
                  value={parameter.value}
                  disabled={!isEditable}
                  placeholder={t("workspace.workflows.create_invite_value_placeholder")}
                  aria-label={t("workspace.workflows.create_invite_parameter_value")}
                  recallSource={parameterPicker.recallSource}
                  onChange={(value) => setParameter(index, { ...parameter, value })}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-slate-500"
                disabled={!isEditable}
                aria-label={t("workspace.workflows.http_request_remove_row")}
                onClick={() => removeParameter(index)}>
                <Trash2Icon />
              </Button>
            </div>
            {error ? (
              <WorkflowFieldError id={`workflow-invite-parameter-${index.toString()}-error`}>
                {error}
              </WorkflowFieldError>
            ) : null}
          </div>
        );
      })}
      {isEditable ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-fit"
          disabled={
            config.linkParameters.length >= WORKFLOW_CREATE_INVITE_LIMITS.maxLinkParameters ||
            createLinkParameterRow(config.linkParameters, questionIds) === null
          }
          onClick={() => {
            const row = createLinkParameterRow(config.linkParameters, questionIds);
            if (row) updateConfig({ linkParameters: [...config.linkParameters, row] });
          }}>
          <PlusIcon />
          {t("workspace.workflows.create_invite_add_link_parameter")}
        </Button>
      ) : null}
    </InspectorCard>
  );

  const OUTPUT_LABELS = {
    link: t("workspace.workflows.create_invite_output_link"),
    inviteId: t("workspace.workflows.create_invite_output_invite_id"),
    contactId: t("workspace.workflows.create_invite_output_contact_id"),
    created: t("workspace.workflows.create_invite_output_created"),
  } as const;

  return (
    <div className="flex flex-col gap-3">
      <WorkflowStepNameField node={node} isEditable={isEditable} onChange={onChange} />
      {renderSurveyCard()}
      {renderEmbeddedDataCard()}
      {renderContactCard()}

      <InspectorCard
        title={t("workspace.workflows.create_invite_external_reference")}
        description={t("workspace.workflows.create_invite_external_reference_description")}
        footer={t("workspace.workflows.create_invite_external_reference_footer")}>
        <WorkflowVariableInput
          value={config.externalReference}
          disabled={!isEditable}
          placeholder={t("workspace.workflows.create_invite_value_placeholder")}
          aria-label={t("workspace.workflows.create_invite_external_reference")}
          recallSource={picker.recallSource}
          onChange={(externalReference) => updateConfig({ externalReference })}
        />
      </InspectorCard>

      <InspectorCard
        title={t("workspace.workflows.create_invite_expires")}
        description={t("workspace.workflows.create_invite_expires_description")}>
        <Select
          value={expiryChoice}
          disabled={!isEditable}
          onValueChange={(choice) => {
            if (choice === "never") updateConfig({ expiry: { type: "never" } });
            else if (choice === "afterDays")
              updateConfig({ expiry: { type: "afterDays", days: DEFAULT_EXPIRY_DAYS } });
            else
              updateConfig({
                expiry: {
                  type: "onDate",
                  date: new Date(Date.now() + DEFAULT_EXPIRY_DAYS * 86_400_000).toISOString(),
                },
              });
          }}>
          <SelectTrigger
            className="h-10 bg-white"
            aria-label={t("workspace.workflows.create_invite_expires")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="never">{t("workspace.workflows.create_invite_expires_never")}</SelectItem>
            <SelectItem value="afterDays">
              {t("workspace.workflows.create_invite_expires_after_days")}
            </SelectItem>
            <SelectItem value="onDate">{t("workspace.workflows.create_invite_expires_on_date")}</SelectItem>
          </SelectContent>
        </Select>
        {renderExpiry()}
      </InspectorCard>

      {renderLinkParametersCard()}

      {/* What later steps get: each Variable as the chip it becomes when inserted with @. */}
      <InspectorCard
        title={t("workspace.workflows.create_invite_variables")}
        description={t("workspace.workflows.create_invite_variables_description")}
        footer={t("workspace.workflows.create_invite_variables_footer")}
        bodyClassName="gap-0 p-0">
        {getCreateInviteVariables(node.id).map((variable) => (
          <div
            key={variable.path}
            className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2">
            <span className="shrink-0 text-sm text-slate-800">
              {OUTPUT_LABELS[variable.label as keyof typeof OUTPUT_LABELS]}
            </span>
            <WorkflowVariableInput
              value={toWorkflowVariableToken(variable.path)}
              disabled
              aria-label={OUTPUT_LABELS[variable.label as keyof typeof OUTPUT_LABELS]}
              className="max-w-[60%] min-w-0 border-none bg-transparent"
              recallSource={picker.recallSource}
              onChange={() => undefined}
            />
          </div>
        ))}
        <p className="px-3 py-2 text-xs text-slate-500">
          {t("workspace.workflows.create_invite_variables_help")}
        </p>
      </InspectorCard>
      {picker.pickerElement}
    </div>
  );
};
