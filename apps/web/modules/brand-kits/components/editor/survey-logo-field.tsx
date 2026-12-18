"use client";

import { type SetStateAction, useId } from "react";
import { type UseFormReturn, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { handleFileUpload } from "@/modules/storage/file-upload";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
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
  // useWatch, not watch(): the React Compiler caches a watch() call on a form passed in as a prop.
  const isLogoHidden = !!useWatch({ control: form.control, name: "isLogoHidden" });
  const logo = useWatch({ control: form.control, name: "logo" }) ?? null;

  // Takes an updater too: an upload applies its URL to the logo as it is when the upload finishes.
  const setLogo = (next: SetStateAction<TLogo | null>) => {
    const current = form.getValues("logo") ?? null;
    const value = typeof next === "function" ? next(current) : next;
    form.setValue("logo", value ?? undefined, { shouldDirty: true });
  };

  return (
    <>
      <AdvancedOptionToggle
        htmlId={hideSwitchId}
        isChecked={isLogoHidden}
        onToggle={(checked) => form.setValue("isLogoHidden", checked, { shouldDirty: true })}
        title={t("workspace.surveys.edit.hide_logo")}
        description={t("workspace.surveys.edit.hide_logo_from_survey")}
        customContainerClass="p-0"
      />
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
