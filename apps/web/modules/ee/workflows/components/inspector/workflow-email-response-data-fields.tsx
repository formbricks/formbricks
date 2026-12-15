"use client";

import { useTranslation } from "react-i18next";
import { type TWorkflowSendEmailActionNode, getIncludeEmbeddedData } from "@formbricks/workflows";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";

/**
 * "Include response data", a field of the Message card: the answers are written into the email body
 * below the message, nothing is attached. Its Embedded Data sub-option follows inside the same box.
 */
export const WorkflowEmailResponseDataFields = ({
  node,
  isEditable,
  updateConfig,
}: Readonly<{
  node: TWorkflowSendEmailActionNode;
  isEditable: boolean;
  updateConfig: (next: Partial<TWorkflowSendEmailActionNode["config"]>) => void;
}>) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3 rounded-md border border-slate-200 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor="workflow-email-attach-response-data" className="text-sm font-medium text-slate-800">
            {t("workspace.workflows.email_attach_response_data_label")}
          </Label>
          <p className="text-xs text-slate-500">
            {t("workspace.workflows.email_attach_response_data_description")}
          </p>
        </div>
        <Switch
          id="workflow-email-attach-response-data"
          checked={node.config.attachResponseData}
          disabled={!isEditable}
          onCheckedChange={(checked) => updateConfig({ attachResponseData: checked })}
        />
      </div>
      {/* Embedded Data is part of the response data: its switch sits in a grey box under the one above,
          so it reads as a sub-option. */}
      {node.config.attachResponseData ? (
        <div className="flex items-start justify-between gap-3 rounded-md bg-slate-50 p-3">
          <div className="flex flex-col">
            <Label htmlFor="workflow-email-include-variables" className="text-sm font-medium">
              {t("workspace.workflows.email_include_variables_label")}
            </Label>
            <p className="text-xs text-slate-500">
              {t("workspace.workflows.email_include_embedded_data_description")}
            </p>
          </div>
          {/* One switch for all Embedded Data: the passed-in fields (Follow-ups' "hidden fields") and
              the computed ones are both Embedded Data now. It sets both settings the step keeps for
              Follow-ups parity; the deprecated name is dropped so the two never mix (ADR 0050). */}
          <Switch
            id="workflow-email-include-variables"
            checked={getIncludeEmbeddedData(node.config) || (node.config.includeHiddenFields ?? false)}
            disabled={!isEditable}
            onCheckedChange={(checked) =>
              updateConfig({
                includeEmbeddedData: checked,
                includeHiddenFields: checked,
                includeVariables: undefined,
              })
            }
          />
        </div>
      ) : null}
    </div>
  );
};
