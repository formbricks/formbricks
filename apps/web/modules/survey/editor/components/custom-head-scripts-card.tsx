"use client";

import { CodeIcon, LockIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { Label } from "@/modules/ui/components/label";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { Textarea } from "@/modules/ui/components/textarea";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface CustomHeadScriptsCardProps {
  localSurvey: TSurvey;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  /** The workspace's own head scripts, which the survey's add to or replace. */
  workspaceHeadScripts: string | null;
  /** Changing them takes Manage access; the save refuses anyone else (`assertCanWriteCustomHeadScripts`). */
  canManage: boolean;
}

type TScriptsMode = NonNullable<TSurvey["customHeadScriptsMode"]>;

/**
 * The link survey's own head scripts, saved with the survey. They stay on the survey rather than on its
 * Links (spec "Link settings"); self-hosted only, so the editor leaves the card out on Cloud.
 */
export const CustomHeadScriptsCard = ({
  localSurvey,
  setLocalSurvey,
  workspaceHeadScripts,
  canManage,
}: Readonly<CustomHeadScriptsCardProps>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const mode: TScriptsMode = localSurvey.customHeadScriptsMode ?? "add";
  const scripts = localSurvey.customHeadScripts ?? "";

  const getSummary = () => {
    if (mode === "replace") return t("workspace.surveys.edit.card_summary.head_scripts_replace");
    return scripts
      ? t("workspace.surveys.edit.card_summary.head_scripts_added")
      : t("workspace.surveys.edit.card_summary.no_head_scripts");
  };

  return (
    <EditorPanel
      title={t("workspace.surveys.edit.custom_head_scripts.title")}
      icon={CodeIcon}
      open={open}
      onOpenChange={setOpen}
      summary={getSummary()}
      description={t("workspace.surveys.edit.custom_head_scripts.description")}
      badge={
        canManage ? undefined : (
          <TooltipRenderer
            tooltipContent={t(
              "common.only_owners_managers_and_manage_access_members_can_perform_this_action"
            )}
            focusableTrigger>
            <LockIcon className="size-3.5 text-slate-500" aria-hidden="true" />
          </TooltipRenderer>
        )
      }>
      <div className="space-y-6">
        <div className="space-y-2">
          <Label id="custom-head-scripts-mode-toggle-label">
            {t("workspace.surveys.edit.custom_head_scripts.script_mode")}
          </Label>
          <p className="text-xs text-slate-500">
            {mode === "add"
              ? t("workspace.surveys.edit.custom_head_scripts.add_mode_description")
              : t("workspace.surveys.edit.custom_head_scripts.replace_mode_description")}
          </p>
          <TabToggle<TScriptsMode>
            id="custom-head-scripts-mode"
            options={[
              { value: "add", label: t("workspace.surveys.edit.custom_head_scripts.add_to_workspace") },
              { value: "replace", label: t("workspace.surveys.edit.custom_head_scripts.replace_workspace") },
            ]}
            value={mode}
            onChange={(customHeadScriptsMode) =>
              setLocalSurvey((survey) => ({ ...survey, customHeadScriptsMode }))
            }
            disabled={!canManage}
          />
        </div>

        <div className={mode === "replace" ? "opacity-50" : undefined}>
          <p className="text-sm font-medium text-slate-800">
            {t("workspace.surveys.edit.custom_head_scripts.workspace_scripts_label")}
          </p>
          {workspaceHeadScripts ? (
            <pre className="mt-2 max-h-32 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs whitespace-pre-wrap text-slate-600">
              {workspaceHeadScripts}
            </pre>
          ) : (
            <p className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-500">
              {t("workspace.surveys.edit.custom_head_scripts.no_workspace_scripts")}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <Label htmlFor="custom-head-scripts">
            {t("workspace.surveys.edit.custom_head_scripts.survey_scripts_label")}
          </Label>
          <p id="custom-head-scripts-help" className="text-xs text-slate-500">
            {t("workspace.surveys.edit.custom_head_scripts.survey_scripts_description")}
          </p>
          <Textarea
            id="custom-head-scripts"
            aria-describedby="custom-head-scripts-help"
            rows={8}
            className="bg-white font-mono text-xs"
            placeholder={t("workspace.surveys.edit.custom_head_scripts.placeholder")}
            value={scripts}
            onChange={(event) => {
              const customHeadScripts = event.target.value || null;
              setLocalSurvey((survey) => ({ ...survey, customHeadScripts }));
            }}
            disabled={!canManage}
          />
        </div>

        <Alert variant="warning" size="small" alertRole="status">
          <AlertDescription>
            {t("workspace.surveys.edit.custom_head_scripts.security_warning")}
          </AlertDescription>
        </Alert>
      </div>
    </EditorPanel>
  );
};
