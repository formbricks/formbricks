"use client";

import { ArrowLeftIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import type { TCreateInviteCardProps } from "@/modules/ee/workflows/components/inspector/create-invite-card-props";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { WorkflowFieldError } from "@/modules/ee/workflows/components/inspector/workflow-field";
import { WorkflowVariableInput } from "@/modules/ee/workflows/components/inspector/workflow-variable-input";
import {
  type TCreateInviteEmbeddedRow,
  setCreateInviteEmbeddedValue,
} from "@/modules/ee/workflows/lib/create-invite-panel";

/**
 * The Create invite panel's Embedded Data card: one row per field the survey lets an invite set, each
 * filled with text and Variables, plus any stored row the survey no longer takes, with its error.
 */
export const CreateInviteEmbeddedDataCard = ({
  node,
  isEditable,
  updateConfig,
  recallSource,
  problemText,
  embedded,
}: Readonly<
  TCreateInviteCardProps & { embedded: { rows: TCreateInviteEmbeddedRow[]; hiddenCount: number } }
>) => {
  const { t } = useTranslation();
  // Which fields aren't listed depends on the survey, so it stays in view; the general rule is behind (i).
  const footer =
    embedded.hiddenCount > 0
      ? t("workspace.workflows.create_invite_embedded_data_hidden", { count: embedded.hiddenCount })
      : undefined;
  return (
    <InspectorCard
      title={t("workspace.workflows.create_invite_embedded_data")}
      info={{
        label: t("workspace.workflows.create_invite_embedded_data_about"),
        content: t("workspace.workflows.create_invite_embedded_data_footer"),
      }}
      description={t("workspace.workflows.create_invite_embedded_data_description")}
      footer={footer}>
      {embedded.rows.length === 0 ? (
        <p className="text-sm text-slate-500">{t("workspace.workflows.create_invite_embedded_data_none")}</p>
      ) : (
        embedded.rows.map((row) => {
          const error = row.index === null ? null : problemText(`embeddedData.${row.index.toString()}.field`);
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
                  recallSource={recallSource}
                  onChange={(value) =>
                    updateConfig({
                      embeddedData: setCreateInviteEmbeddedValue(node.config.embeddedData, row.field, value),
                    })
                  }
                />
              </div>
              {error ? (
                <WorkflowFieldError id={`workflow-invite-ed-${row.field}-error`}>{error}</WorkflowFieldError>
              ) : null}
            </div>
          );
        })
      )}
    </InspectorCard>
  );
};
