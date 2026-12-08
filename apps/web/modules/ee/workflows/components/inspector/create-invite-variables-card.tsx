"use client";

import { useTranslation } from "react-i18next";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import {
  getCreateInviteVariables,
  toWorkflowVariableToken,
} from "@/modules/ee/workflows/lib/variable-picker";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";

/**
 * What later steps get from a Create invite step: each Variable as the chip it becomes when inserted with
 * `@` (a disabled Variable field holding its token, so the chip is the very one an insert shows).
 */
export const CreateInviteVariablesCard = ({
  nodeId,
  recallSource,
}: Readonly<{ nodeId: string; recallSource: TEditorRecallSource }>) => {
  const { t } = useTranslation();
  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_variables")}
      info={{
        label: t("workspace.workflows.create_invite_variables_about"),
        content: (
          <span className="flex flex-col gap-2">
            <span>{t("workspace.workflows.create_invite_variables_help")}</span>
            <span>{t("workspace.workflows.create_invite_variables_footer")}</span>
          </span>
        ),
      }}
      description={t("workspace.workflows.create_invite_variables_description")}
      bodyClassName="gap-0 p-0">
      {getCreateInviteVariables(nodeId, t).map((variable) => (
        <div
          key={variable.path}
          className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2">
          <span className="shrink-0 text-sm text-slate-800">{variable.label}</span>
          <WorkflowVariableInput
            value={toWorkflowVariableToken(variable.path)}
            disabled
            aria-label={variable.label}
            className="max-w-[60%] min-w-0 border-none bg-transparent"
            recallSource={recallSource}
            onChange={() => undefined}
          />
        </div>
      ))}
    </InspectorCard>
  );
};
