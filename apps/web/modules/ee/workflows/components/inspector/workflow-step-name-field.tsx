"use client";

import { useTranslation } from "react-i18next";
import type { TWorkflowNode } from "@formbricks/workflows";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { Input } from "@/modules/ui/components/input";

// Mirrors `ZWorkflowNodeBase.label` (1–120 characters); blank means "use the step type's name".
const STEP_NAME_MAX_LENGTH = 120;

/**
 * A step's own name, shown as its card title in place of the type ("Enterprise customer?" rather
 * than "If / Else"). Optional: cleared, the card falls back to the translated type name. A card like
 * every other setting in the panel; its title is the input's label.
 */
export const WorkflowStepNameField = <TNode extends TWorkflowNode>({
  node,
  isEditable,
  onChange,
}: Readonly<{ node: TNode; isEditable: boolean; onChange: (next: TNode) => void }>) => {
  const { t } = useTranslation();
  const id = `workflow-step-name-${node.id}`;

  return (
    <InspectorCard title={<label htmlFor={id}>{t("workspace.workflows.step_name")}</label>}>
      <Input
        id={id}
        value={node.label ?? ""}
        maxLength={STEP_NAME_MAX_LENGTH}
        disabled={!isEditable}
        placeholder={t("workspace.workflows.step_name_placeholder")}
        onChange={(event) => {
          const label = event.target.value.trimStart();
          const { label: _previous, ...rest } = node;
          onChange((label ? { ...rest, label } : rest) as TNode);
        }}
      />
    </InspectorCard>
  );
};
