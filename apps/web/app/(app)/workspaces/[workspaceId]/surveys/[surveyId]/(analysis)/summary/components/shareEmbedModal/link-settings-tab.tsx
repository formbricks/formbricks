"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import { TI18nString } from "@formbricks/types/i18n";
import { TSurvey, TSurveyMetadata } from "@formbricks/types/surveys/types";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { createI18nString, extractLanguageCodes, getEnabledLanguages } from "@/lib/i18n/utils";
import { saveSurvey } from "@/modules/survey/editor/lib/api-client";
import { Button } from "@/modules/ui/components/button";
import { FileInput } from "@/modules/ui/components/file-input";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
  FormProvider,
} from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface LinkSettingsTabProps {
  readonly isReadOnly: boolean;
  readonly locale: string;
  readonly isStorageConfigured: boolean;
}

interface LinkSettingsFormData {
  title: TI18nString;
  description: TI18nString;
  ogImage?: string;
}

export const LinkSettingsTab = ({ isReadOnly, locale, isStorageConfigured }: LinkSettingsTabProps) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { survey, replaceSurvey } = useSurvey();
  const enabledLanguages = getEnabledLanguages(survey.languages);
  const hasMultipleLanguages = enabledLanguages.length > 1;

  // Set default language - use 'default' if no multi-language is set up
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty language code reads as the default
  const surveyDefaultLanguageCode = survey.languages.find((lang) => lang.default)?.language.code || "default";
  const defaultLanguageCode = hasMultipleLanguages ? surveyDefaultLanguageCode : "default";

  const languageCodes = useMemo(() => extractLanguageCodes(survey.languages), [survey.languages]);

  const [selectedLanguageCode, setSelectedLanguageCode] = useState(defaultLanguageCode);
  const [isSaving, setIsSaving] = useState(false);

  // Current language code for metadata storage
  const currentLangCode = selectedLanguageCode === defaultLanguageCode ? "default" : selectedLanguageCode;

  // Initialize form with current values - memoize to prevent re-initialization
  const initialFormData = useMemo(() => {
    const metadata = survey.metadata || {
      title: createI18nString("", languageCodes),
      description: createI18nString("", languageCodes),
      ogImage: undefined,
    };

    return {
      title: metadata.title ?? createI18nString("", languageCodes),
      description: metadata.description ?? createI18nString("", languageCodes),
      ogImage: metadata.ogImage ?? "",
    };
  }, [survey.metadata, languageCodes]);

  const form = useForm<LinkSettingsFormData>({
    defaultValues: initialFormData,
  });

  const {
    handleSubmit,
    setValue,
    reset,
    formState: { isDirty },
  } = form;

  const handleFileUpload = (urls: string[] | undefined) => {
    if (urls && urls.length > 0) {
      setValue("ogImage", urls[0], { shouldDirty: true });
    } else {
      // Handle removal of the image
      setValue("ogImage", "", { shouldDirty: true });
    }
  };

  const onSubmit = async (data: LinkSettingsFormData) => {
    if (isSaving || isReadOnly) return;

    setIsSaving(true);

    // Get current linkMetadata
    const currentSurveyMetadata = survey.metadata || {
      title: createI18nString("", languageCodes),
      description: createI18nString("", languageCodes),
      ogImage: undefined,
    };

    // Merge form data with existing linkMetadata
    const updatedTitle: TI18nString = {
      ...currentSurveyMetadata.title,
      ...data.title,
    };

    const updatedDescription: TI18nString = {
      ...currentSurveyMetadata.description,
      ...data.description,
    };

    const updatedSurveyMetadata: TSurveyMetadata = {
      title: updatedTitle,
      description: updatedDescription,
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- a cleared image field stores no image
      ogImage: data.ogImage || undefined,
    };

    const updatedSurvey: TSurvey = {
      ...survey,
      metadata: updatedSurveyMetadata,
    };

    try {
      replaceSurvey(await saveSurvey(updatedSurvey));
      toast.success(t("workspace.surveys.edit.settings_saved_successfully"));
      reset(data);
      // The save route only marks the page for revalidation; the server action it replaced also
      // re-rendered it, which is what refreshes the survey this tab and the others save from.
      router.refresh();
    } catch {
      toast.error(t("common.something_went_wrong_please_try_again"));
    }

    setIsSaving(false);
  };

  const inputFields: {
    name: "title" | "description";
    label: string;
    description: string;
    placeholder: string;
  }[] = [
    {
      name: "title",
      label: t("workspace.surveys.share.link_settings.link_title"),
      description: t("workspace.surveys.share.link_settings.link_title_description"),
      placeholder: survey.name,
    },
    {
      name: "description",
      label: t("workspace.surveys.share.link_settings.link_description"),
      description: t("workspace.surveys.share.link_settings.link_description_description"),
      placeholder: "Please complete this survey.",
    },
  ];

  return (
    <div className="px-1">
      <FormProvider {...form}>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
          {/* Language Selection - only show if survey has multiple languages */}
          {hasMultipleLanguages && (
            <FormItem>
              <FormLabel>{t("common.language")}</FormLabel>
              <FormDescription>
                {t("workspace.surveys.share.link_settings.language_help_text")}
              </FormDescription>
              <FormControl>
                <Select value={selectedLanguageCode} onValueChange={setSelectedLanguageCode}>
                  <SelectTrigger className="bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {enabledLanguages.map((lang) => (
                      <SelectItem key={lang.language.code} value={lang.language.code} className="bg-white">
                        {getLanguageLabel(lang.language.code, locale)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormControl>
            </FormItem>
          )}

          {inputFields.map((inputField) => {
            return (
              <FormField
                key={inputField.name}
                control={form.control}
                name={inputField.name}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{inputField.label}</FormLabel>
                    <FormDescription>{inputField.description}</FormDescription>
                    <FormControl>
                      <Input
                        value={field.value[currentLangCode] || ""}
                        className="bg-white"
                        onChange={(e) => {
                          const updatedValue = {
                            ...field.value,
                            [currentLangCode]: e.target.value,
                          };
                          field.onChange(updatedValue);
                        }}
                        placeholder={inputField.placeholder}
                        disabled={isReadOnly}
                      />
                    </FormControl>
                    <FormError />
                  </FormItem>
                )}
              />
            );
          })}

          {/* Preview Image */}
          <FormField
            control={form.control}
            name="ogImage"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("workspace.surveys.share.link_settings.preview_image")}</FormLabel>
                <FormDescription>
                  {t("workspace.surveys.share.link_settings.preview_image_description")}
                </FormDescription>
                <FormControl>
                  <FileInput
                    id={`og-image-upload-${survey.id}`}
                    allowedFileExtensions={["png", "jpeg", "jpg", "webp"]}
                    workspaceId={survey.workspaceId}
                    onFileUpload={handleFileUpload}
                    fileUrl={field.value}
                    maxSizeInMB={5}
                    disabled={isReadOnly}
                    isStorageConfigured={isStorageConfigured}
                  />
                </FormControl>
                <FormError />
              </FormItem>
            )}
          />

          {/* Save Button */}
          <Button type="submit" disabled={isSaving || isReadOnly || !isDirty}>
            {isSaving ? t("common.saving") : t("common.save")}
          </Button>
        </form>
      </FormProvider>
    </div>
  );
};
