"use client";

import { useState } from "react";
import { toast } from "react-hot-toast";
import { Trans, useTranslation } from "react-i18next";
import { PHOTO_MAX_MEGAPIXELS, PHOTO_MAX_SOURCE_MB } from "@formbricks/types/storage";
import type {
  TSurveyCesElement,
  TSurveyCsatElement,
  TSurveyElement,
  TSurveyFileUploadElement,
  TSurveyNPSElement,
  TSurveyOpenTextElement,
  TSurveyRatingElement,
} from "@formbricks/types/surveys/elements";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { useFileUploadLimit } from "@/modules/survey/editor/hooks/use-file-upload-limit";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { FieldError } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { FeatureUpsellInline } from "@/modules/upsell/components/feature-upsell-context";

/**
 * The switches that change how a question behaves rather than what the respondent reads. They sit in the
 * question's Settings tab, ahead of its validation rules; the Content tab keeps the text.
 */

type TUpdateElement = (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;

export const LongAnswerToggle = ({
  element,
  elementIdx,
  updateElement,
}: Readonly<{ element: TSurveyOpenTextElement; elementIdx: number; updateElement: TUpdateElement }>) => {
  const { t } = useTranslation();
  return (
    <AdvancedOptionToggle
      isChecked={element.longAnswer !== false}
      onToggle={(checked: boolean) => updateElement(elementIdx, { longAnswer: checked })}
      htmlId={`longAnswer-${element.id}`}
      title={t("workspace.surveys.edit.long_answer")}
      description={t("workspace.surveys.edit.long_answer_toggle_description")}
      disabled={element.inputType !== "text"}
      customContainerClass="p-0"
    />
  );
};

/** Scale questions: star ratings have no colours, so the switch is not offered for them. */
export const ColorCodingToggle = ({
  element,
  elementIdx,
  updateElement,
}: Readonly<{
  element: TSurveyNPSElement | TSurveyRatingElement | TSurveyCsatElement | TSurveyCesElement;
  elementIdx: number;
  updateElement: TUpdateElement;
}>) => {
  const { t } = useTranslation();
  if ("scale" in element && element.scale === "star") return null;
  return (
    <AdvancedOptionToggle
      isChecked={element.isColorCodingEnabled}
      onToggle={() => updateElement(elementIdx, { isColorCodingEnabled: !element.isColorCodingEnabled })}
      htmlId="isColorCodingEnabled"
      title={t("workspace.surveys.edit.add_color_coding")}
      description={t("workspace.surveys.edit.add_color_coding_description")}
      childBorder
      customContainerClass="p-0"
    />
  );
};

export const FileUploadSettings = ({
  element,
  elementIdx,
  updateElement,
  workspace,
  isFormbricksCloud,
}: Readonly<{
  element: TSurveyFileUploadElement;
  elementIdx: number;
  updateElement: TUpdateElement;
  workspace: TWorkspaceWithoutCustomCss;
  isFormbricksCloud: boolean;
}>) => {
  const { t } = useTranslation();
  const [isMaxSizeError, setIsMaxSizeError] = useState(false);
  const fileUploadLimit = useFileUploadLimit(workspace.id);
  // Until the plan's cap is known, or if it can't be read, offer the smallest one.
  const maxSizeInMBLimit = fileUploadLimit.data?.maxFileSizeMB ?? 10;

  const handleMaxSizeInMBToggle = (checked: boolean) => {
    const defaultMaxSizeInMB = isFormbricksCloud ? maxSizeInMBLimit : 1024;

    setIsMaxSizeError(false);
    updateElement(elementIdx, { maxSizeInMB: checked ? defaultMaxSizeInMB : undefined });
  };

  return (
    <div className="flex flex-col gap-4">
      <AdvancedOptionToggle
        isChecked={element.allowMultipleFiles}
        onToggle={() => updateElement(elementIdx, { allowMultipleFiles: !element.allowMultipleFiles })}
        htmlId="allowMultipleFile"
        title={t("workspace.surveys.edit.allow_multiple_files")}
        description={t("workspace.surveys.edit.let_people_upload_up_to_25_files_at_the_same_time")}
        childBorder
        customContainerClass="p-0"></AdvancedOptionToggle>

      <AdvancedOptionToggle
        isChecked={!!element.maxSizeInMB}
        onToggle={handleMaxSizeInMBToggle}
        htmlId="maxFileSize"
        title={t("workspace.surveys.edit.max_file_size")}
        description={t("workspace.surveys.edit.limit_the_maximum_file_size")}
        childBorder
        customContainerClass="p-0">
        <div className="bg-slate-50 p-4">
          <Label
            htmlFor="fileSizeLimit"
            className="block cursor-pointer leading-5 font-semibold text-slate-700">
            <Trans
              i18nKey="workspace.surveys.edit.limit_upload_file_size_to_mb"
              components={{
                fileSizeInput: (
                  <Input
                    type="number"
                    id="fileSizeLimit"
                    aria-describedby={isMaxSizeError ? "fileSizeLimit-error" : undefined}
                    min={1}
                    value={element.maxSizeInMB}
                    onChange={(e) => {
                      const parsedValue = Number.parseInt(e.target.value, 10);
                      if (Number.isNaN(parsedValue)) {
                        return;
                      }

                      if (isFormbricksCloud && parsedValue > maxSizeInMBLimit) {
                        toast.error(
                          t("workspace.surveys.edit.max_file_size_limit_is_mb", {
                            maxSize: maxSizeInMBLimit,
                          })
                        );
                        setIsMaxSizeError(true);
                        updateElement(elementIdx, { maxSizeInMB: maxSizeInMBLimit });
                        return;
                      }

                      setIsMaxSizeError(false);
                      // A file size limit below 1 MB is meaningless, so clamp zero and negative values.
                      updateElement(elementIdx, { maxSizeInMB: Math.max(1, parsedValue) });
                    }}
                    className="mr-2 ml-2 inline w-20 bg-white text-center text-sm"
                  />
                ),
              }}
            />
          </Label>
          <FieldError
            id="fileSizeLimit-error"
            message={
              isMaxSizeError
                ? t("workspace.surveys.edit.max_file_size_limit_is_mb", { maxSize: maxSizeInMBLimit })
                : undefined
            }
            className="[&_svg]:hidden [&>p]:mb-0 [&>p]:text-xs [&>p]:text-red-500"
          />
        </div>
      </AdvancedOptionToggle>

      {/* ADR 0120: off unless the author turns it on; a missing value means off. */}
      <AdvancedOptionToggle
        isChecked={element.optimizePhotos === true}
        onToggle={(checked: boolean) => updateElement(elementIdx, { optimizePhotos: checked })}
        htmlId={`optimizePhotos-${element.id}`}
        title={t("workspace.surveys.edit.optimize_photos")}
        description={t("workspace.surveys.edit.optimize_photos_description", {
          maxMegapixels: PHOTO_MAX_MEGAPIXELS,
          maxMegabytes: PHOTO_MAX_SOURCE_MB,
        })}
        customContainerClass="p-0"
      />

      {/* Files up to 1 GB, while they are for sale (ADR 0103). It renders only for "upsell". */}
      <FeatureUpsellInline
        feature="uploads-1gb"
        description={t("workspace.surveys.edit.uploads_1gb_upsell_description")}
      />
    </div>
  );
};
