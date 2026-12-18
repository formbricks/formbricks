"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TWorkflowCreateInviteActionNode } from "@formbricks/workflows";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { getCreateInviteVariables } from "@/modules/ee/workflows/lib/variable-picker";
import { InfoTooltip } from "@/modules/ui/components/info-tooltip";

/** The tooltip next to an output whose meaning its name alone doesn't carry. */
const getOutputHelp = (path: string, t: TFunction): string | null => {
  switch (path.split(".").pop()) {
    case "contactId":
      return t("workspace.workflows.create_invite_output_contact_id_help");
    case "contactEmail":
      return t("workspace.workflows.create_invite_output_contact_email_help");
    case "isContactFound":
      return t("workspace.workflows.create_invite_output_contact_found_help");
    case "isNewInvite":
      return t("workspace.workflows.create_invite_output_created_help");
    default:
      return null;
  }
};

/**
 * What later steps get from a Create invite step: each Variable as the chip it becomes when inserted with
 * `@`, drawn with the recall chip's classes (`recall-node.tsx`) but static, so it reads at full contrast.
 */
export const CreateInviteVariablesCard = ({ node }: Readonly<{ node: TWorkflowCreateInviteActionNode }>) => {
  const { t } = useTranslation();
  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_variables")}
      description={t("workspace.workflows.create_invite_variables_description")}
      bodyClassName="gap-0 p-0">
      {getCreateInviteVariables(node, t).map((variable) => {
        const help = getOutputHelp(variable.path, t);
        return (
          <div
            key={variable.path}
            className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2">
            <span className="flex shrink-0 items-center gap-1 text-sm text-slate-800">
              {variable.label}
              {help ? (
                <InfoTooltip label={variable.label} className="font-normal">
                  {help}
                </InfoTooltip>
              ) : null}
            </span>
            <span
              className="recall-node inline-flex h-fit min-w-0 items-baseline truncate rounded-md border border-teal-200 bg-teal-50 px-1.5 text-sm whitespace-nowrap text-slate-800"
              aria-label={variable.label}>
              <span className="mr-0.5 font-serif text-teal-600">@</span>
              {variable.path.split(".").pop()}
            </span>
          </div>
        );
      })}
    </InspectorCard>
  );
};
