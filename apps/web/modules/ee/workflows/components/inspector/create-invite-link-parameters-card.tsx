"use client";

import { useAtomValue } from "jotai";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  type TWorkflowInviteLinkParameter,
  WORKFLOW_CREATE_INVITE_LIMITS,
  WORKFLOW_INVITE_PREFILL_KEY,
  findWorkflowFixedEmailWithInviteLink,
  insertsOnlyWorkflowTriggerOwnVariables,
} from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { WorkflowFieldError } from "@/modules/ee/workflows/components/inspector/workflow-field";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import { useWorkflowVariablePicker } from "@/modules/ee/workflows/components/variable-picker/use-workflow-variable-picker";
import { useStableRowKeys } from "@/modules/ee/workflows/hooks/use-stable-row-keys";
import {
  changeLinkParameterKey,
  createLinkParameterRow,
  getAvailableLinkParameterKeys,
} from "@/modules/ee/workflows/lib/create-invite-panel";
import { workflowDefinitionAtom } from "@/modules/ee/workflows/state/editor";
import { Button } from "@/modules/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

/**
 * The Create invite panel's Extra link parameters card: fixed keys and question prefills added to the
 * link. A fixed email that sends this step's link makes these take the trigger's own Variables and fixed
 * text only (ADR 0082): their picker offers only those, and says why.
 */
export const CreateInviteLinkParametersCard = ({
  node,
  isEditable,
  updateConfig,
  problemText,
  questionIds,
  questionLabels,
}: Readonly<
  Omit<TCreateInviteCardProps, "recallSource"> & {
    questionIds: readonly string[];
    /** Looked up by id; `Map` so an id such as `constructor` finds nothing rather than a prototype member. */
    questionLabels: ReadonlyMap<string, string>;
  }
>) => {
  const { t } = useTranslation();
  const { linkParameters } = node.config;
  const definition = useAtomValue(workflowDefinitionAtom);
  const fixedEmail = definition ? findWorkflowFixedEmailWithInviteLink(definition.nodes, node.id) : undefined;
  const parameterPicker = useWorkflowVariablePicker({
    nodeId: node.id,
    restrictTo: fixedEmail ? "triggerOwn" : undefined,
  });
  const rowKeys = useStableRowKeys(linkParameters.length);
  const questionLabel = (id: string) => questionLabels.get(id) ?? id;
  const keyLabel = (key: string): string =>
    key === WORKFLOW_INVITE_PREFILL_KEY ? t("workspace.workflows.create_invite_parameter_prefill") : key;

  const setParameter = (index: number, next: TWorkflowInviteLinkParameter) =>
    updateConfig({ linkParameters: linkParameters.map((current, i) => (i === index ? next : current)) });
  const removeParameter = (index: number) => {
    rowKeys.remove(index);
    updateConfig({ linkParameters: linkParameters.filter((_, i) => i !== index) });
  };
  const nextRow = createLinkParameterRow(linkParameters, questionIds);

  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_link_parameters")}
      info={{
        label: t("workspace.workflows.create_invite_link_parameters_about"),
        content: t("workspace.workflows.create_invite_link_parameters_footer"),
      }}
      description={t("workspace.workflows.create_invite_link_parameters_description")}>
      {fixedEmail ? (
        <p className="text-xs text-slate-500">
          {t("workspace.workflows.create_invite_link_parameters_fixed_email", {
            step: fixedEmail.label ?? t("workspace.workflows.send_email"),
          })}
        </p>
      ) : null}
      {linkParameters.map((parameter, index) => {
        const readsStepOutput = fixedEmail && !insertsOnlyWorkflowTriggerOwnVariables(parameter.value);
        const error =
          problemText(`linkParameters.${index.toString()}.key`) ??
          problemText(`linkParameters.${index.toString()}.questionId`) ??
          (readsStepOutput
            ? t("workspace.workflows.validation_problem_create_invite_fixed_email_link_parameter")
            : null);
        return (
          <div key={rowKeys.keys[index]} className="flex flex-col gap-1">
            <div className="flex items-start gap-2">
              <Select
                value={parameter.key}
                disabled={!isEditable}
                onValueChange={(key) =>
                  setParameter(index, changeLinkParameterKey(linkParameters, index, key, questionIds))
                }>
                <SelectTrigger
                  className="h-10 w-36 shrink-0 bg-white"
                  aria-label={t("workspace.workflows.create_invite_parameter_key")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {getAvailableLinkParameterKeys(linkParameters, index).map((key) => (
                    <SelectItem key={key} value={key}>
                      {keyLabel(key)}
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
              <TooltipRenderer tooltipContent={t("workspace.workflows.http_request_remove_row")}>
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
              </TooltipRenderer>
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
            linkParameters.length >= WORKFLOW_CREATE_INVITE_LIMITS.maxLinkParameters || nextRow === null
          }
          onClick={() => {
            if (nextRow) updateConfig({ linkParameters: [...linkParameters, nextRow] });
          }}>
          <PlusIcon />
          {t("workspace.workflows.create_invite_add_link_parameter")}
        </Button>
      ) : null}
    </InspectorCard>
  );
};
