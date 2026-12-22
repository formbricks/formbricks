"use client";

import { AlertTriangleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { cn } from "@/lib/cn";
import { saveSurvey } from "@/modules/survey/editor/lib/api-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormProvider,
} from "@/modules/ui/components/form";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

interface CustomHtmlTabProps {
  workspaceCustomScripts: string | null | undefined;
  isReadOnly: boolean;
  /** Off on an instance whose surveys share the app's domain (`areCustomHeadScriptsEnabled`). */
  areHeadScriptsEnabled: boolean;
}

interface CustomHtmlFormData {
  customHeadScripts: string;
  customHeadScriptsMode: TSurvey["customHeadScriptsMode"];
}

export const CustomHtmlTab = ({
  workspaceCustomScripts,
  isReadOnly,
  areHeadScriptsEnabled,
}: Readonly<CustomHtmlTabProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { survey, replaceSurvey } = useSurvey();
  const [isSaving, setIsSaving] = useState(false);

  const form = useForm<CustomHtmlFormData>({
    defaultValues: {
      customHeadScripts: survey.customHeadScripts ?? "",
      customHeadScriptsMode: survey.customHeadScriptsMode ?? "add",
    },
  });

  const {
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { isDirty },
  } = form;

  const scriptsMode = watch("customHeadScriptsMode");

  const onSubmit = async (data: CustomHtmlFormData) => {
    if (isSaving || isReadOnly) return;

    setIsSaving(true);

    const updatedSurvey: TSurvey = {
      ...survey,
      customHeadScripts: data.customHeadScripts || null,
      customHeadScriptsMode: data.customHeadScriptsMode,
    };

    try {
      replaceSurvey(await saveSurvey(updatedSurvey));
      toast.success(t("workspace.surveys.share.custom_html.saved_successfully"));
      reset(data);
      // The save route only marks the page for revalidation; the server action it replaced also
      // re-rendered it, which is what refreshes the survey this tab and the others save from.
      router.refresh();
    } catch {
      toast.error(t("common.something_went_wrong_please_try_again"));
    }

    setIsSaving(false);
  };

  return (
    <div className="px-1">
      <FormProvider {...form}>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
          {!areHeadScriptsEnabled && (
            <Alert variant="info" alertRole="status">
              <AlertDescription>{t("common.custom_head_scripts_disabled")}</AlertDescription>
            </Alert>
          )}
          {/* Mode Toggle */}
          <div className="space-y-2">
            <FormLabel>{t("workspace.surveys.share.custom_html.script_mode")}</FormLabel>
            <p className="text-xs text-slate-500">
              {scriptsMode === "add"
                ? t("workspace.surveys.share.custom_html.add_mode_description")
                : t("workspace.surveys.share.custom_html.replace_mode_description")}
            </p>
            <TabToggle
              id="custom-scripts-mode"
              options={[
                { value: "add", label: t("workspace.surveys.share.custom_html.add_to_workspace") },
                { value: "replace", label: t("workspace.surveys.share.custom_html.replace_workspace") },
              ]}
              defaultSelected={scriptsMode ?? "add"}
              onChange={(value) => setValue("customHeadScriptsMode", value, { shouldDirty: true })}
              disabled={isReadOnly}
            />
          </div>

          {/* Workspace Scripts Preview */}
          {workspaceCustomScripts && (
            <div className={scriptsMode === "replace" ? "opacity-50" : ""}>
              <FormLabel>{t("workspace.surveys.share.custom_html.workspace_scripts_label")}</FormLabel>
              <div className="mt-2 max-h-32 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3">
                <pre className="font-mono text-xs whitespace-pre-wrap text-slate-600">
                  {workspaceCustomScripts}
                </pre>
              </div>
            </div>
          )}

          {!workspaceCustomScripts && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="text-sm text-slate-500">
                {t("workspace.surveys.share.custom_html.no_workspace_scripts")}
              </p>
            </div>
          )}

          {/* Survey Scripts */}
          <FormField
            control={form.control}
            name="customHeadScripts"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("workspace.surveys.share.custom_html.survey_scripts_label")}</FormLabel>
                <FormDescription>
                  {t("workspace.surveys.share.custom_html.survey_scripts_description")}
                </FormDescription>
                <FormControl>
                  <textarea
                    rows={8}
                    placeholder={t("workspace.surveys.share.custom_html.placeholder")}
                    className={cn(
                      "flex w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-800 placeholder:text-slate-400 focus:border-brand-dark focus:ring-2 focus:ring-slate-400 focus:ring-offset-2 focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
                    )}
                    {...field}
                    disabled={isReadOnly}
                  />
                </FormControl>
              </FormItem>
            )}
          />

          {/* Save Button */}
          <Button type="submit" disabled={isSaving || isReadOnly || !isDirty}>
            {isSaving ? t("common.saving") : t("common.save")}
          </Button>
          {isReadOnly && (
            <Alert variant="warning" alertRole="status">
              <AlertDescription>
                {t("common.only_owners_managers_and_manage_access_members_can_perform_this_action")}
              </AlertDescription>
            </Alert>
          )}
          {/* Security Warning */}
          <Alert variant="warning" className="flex items-start gap-2" alertRole="status">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <AlertDescription>{t("workspace.surveys.share.custom_html.security_warning")}</AlertDescription>
          </Alert>
        </form>
      </FormProvider>
    </div>
  );
};
