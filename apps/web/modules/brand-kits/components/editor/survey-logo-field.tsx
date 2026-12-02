"use client";

import { type SetStateAction, useId } from "react";
import type { UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { handleFileUpload } from "@/modules/storage/file-upload";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { KitLogoField } from "./kit-logo-field";

interface SurveyLogoFieldProps {
  form: UseFormReturn<TWorkspaceStyling | TSurveyStyling>;
  /** The survey's workspace, where its own logo is uploaded. */
  workspaceId: string;
  isStorageConfigured: boolean;
}

/**
 * The survey editor's Logo panel: hide the logo, or give this survey a logo of its own in place of the
 * kit's. Both are saved in the survey's styling (`isLogoHidden`, `logo`).
 */
export const SurveyLogoField = ({
  form,
  workspaceId,
  isStorageConfigured,
}: Readonly<SurveyLogoFieldProps>) => {
  const { t } = useTranslation();
  const hideSwitchId = useId();
  const isLogoHidden = !!form.watch("isLogoHidden");
  const logo = form.watch("logo") ?? null;

  // Takes an updater too: an upload applies its URL to the logo as it is when the upload finishes.
  const setLogo = (next: SetStateAction<TLogo | null>) => {
    const current = form.getValues("logo") ?? null;
    const value = typeof next === "function" ? next(current) : next;
    form.setValue("logo", value ?? undefined, { shouldDirty: true });
  };

  return (
    <>
      <div className="flex items-start gap-3">
        <Switch
          id={hideSwitchId}
          checked={isLogoHidden}
          onCheckedChange={(checked) => form.setValue("isLogoHidden", checked, { shouldDirty: true })}
        />
        <div>
          <Label htmlFor={hideSwitchId} className="text-sm font-medium text-slate-700">
            {t("workspace.surveys.edit.hide_logo")}
          </Label>
          <p className="text-xs text-slate-500">{t("workspace.surveys.edit.hide_logo_from_survey")}</p>
        </div>
      </div>
      {!isLogoHidden && (
        <KitLogoField
          logo={logo}
          onChange={setLogo}
          uploadFile={(file) => handleFileUpload(file, workspaceId)}
          isStorageConfigured={isStorageConfigured}
          hint={t("workspace.surveys.edit.logo_this_survey_only")}
        />
      )}
    </>
  );
};
