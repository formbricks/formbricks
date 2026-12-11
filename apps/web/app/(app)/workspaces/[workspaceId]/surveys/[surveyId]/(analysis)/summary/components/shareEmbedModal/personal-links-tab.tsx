"use client";

import { CalendarIcon, ChevronDownIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSegment } from "@formbricks/types/segment";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { DocumentationLinks } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/shareEmbedModal/documentation-links";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { getTranslatedPersonalLinkError } from "@/modules/ee/contacts/lib/personal-link-errors";
import { Button } from "@/modules/ui/components/button";
import { DatePicker } from "@/modules/ui/components/date-picker";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormProvider,
} from "@/modules/ui/components/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";
import { PreviewField, PreviewPicture } from "@/modules/upsell/components/upsell-parts";
import { generatePersonalLinks } from "../../lib/api-client";

// The segment in the Personal links upsell's picture of the tab. Data, not copy.
const SAMPLE_SEGMENT = "Power users";

interface PersonalLinksTabProps {
  readonly surveyId: string;
  readonly segments: TSegment[];
  /** Contacts access: "on" shows the form, "upsell" the inline upsell. The modal drops the tab when hidden. */
  readonly contactsAccess: "on" | "upsell";
  readonly isFormbricksCloud: boolean;
  readonly isOwnerOrManager: boolean;
}

interface PersonalLinksFormData {
  selectedSegment: string;
  expiryDate: Date | null;
}

// A personal link has to expire in the future, so the calendar starts at tomorrow.
const getTomorrow = (): Date => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(0, 0, 0, 0);
  return tomorrow;
};

export const PersonalLinksTab = ({
  segments,
  surveyId,
  contactsAccess,
  isFormbricksCloud,
  isOwnerOrManager,
}: PersonalLinksTabProps) => {
  const { t, i18n } = useTranslation();
  const { workspace } = useWorkspace();

  const form = useForm<PersonalLinksFormData>({
    defaultValues: {
      selectedSegment: "",
      expiryDate: null,
    },
  });

  const { watch } = form;
  const selectedSegment = watch("selectedSegment");
  const expiryDate = watch("expiryDate");

  const [isGenerating, setIsGenerating] = useState(false);
  const publicSegments = segments.filter((segment) => !segment.isPrivate);

  // Utility function for file downloads
  const downloadFile = (url: string, filename: string) => {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleGenerateLinks = async () => {
    if (!selectedSegment || isGenerating) return;

    setIsGenerating(true);

    // Show initial toast
    toast.loading(t("workspace.surveys.share.personal_links.generating_links_toast"), {
      duration: 5000,
      id: "generating-links",
    });

    let result: Awaited<ReturnType<typeof generatePersonalLinks>>;
    try {
      result = await generatePersonalLinks({
        surveyId: surveyId,
        segmentId: selectedSegment,
        expirationDays: expiryDate
          ? Math.max(1, Math.floor((expiryDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)))
          : undefined,
      });
    } catch (error) {
      // The refusals the tab explains arrive as a personal-link error code; anything else keeps its reason.
      const errorMessage = getV3ApiErrorMessage(
        error,
        t("workspace.surveys.share.personal_links.error_generating_links")
      );
      toast.error(getTranslatedPersonalLinkError(errorMessage, t), {
        duration: 5000,
        id: "generating-links",
      });
      setIsGenerating(false);
      return;
    }

    const fileName = result.fileName || "personal-links.csv";
    const file = new File([result.csvContent], fileName, {
      type: "text/csv",
    });

    try {
      const url = URL.createObjectURL(file);
      downloadFile(url, fileName);
      URL.revokeObjectURL(url);
    } catch {
      toast.error(t("workspace.surveys.share.personal_links.error_generating_links"));
      setIsGenerating(false);
      return;
    }

    toast.success(t("workspace.surveys.share.personal_links.links_generated_success_toast"), {
      duration: 5000,
      id: "generating-links",
    });

    setIsGenerating(false);
  };

  // Button state logic
  const isButtonDisabled = !selectedSegment || isGenerating || publicSegments.length === 0;
  const buttonText = isGenerating
    ? t("workspace.surveys.share.personal_links.generating_links")
    : t("workspace.surveys.share.personal_links.generate_and_download_links");

  if (contactsAccess === "upsell") {
    // The tab as it would be, with a sample segment and switched off, then the upsell under it.
    return (
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <PreviewPicture className="flex flex-col gap-5 p-4">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-slate-800">{t("common.recipients")}</span>
            <PreviewField className="justify-between">
              {SAMPLE_SEGMENT}
              <ChevronDownIcon className="size-4 text-slate-400" aria-hidden="true" />
            </PreviewField>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-slate-800">
              {t("workspace.surveys.share.personal_links.expiry_date_optional")}
            </span>
            <PreviewField className="w-64 text-slate-400">
              <CalendarIcon className="size-4" aria-hidden="true" />
            </PreviewField>
          </div>
          <div className="flex h-9 w-fit items-center gap-2 rounded-md bg-slate-900 px-4 text-sm font-medium text-white">
            <DownloadIcon className="size-4" aria-hidden="true" />
            {t("workspace.surveys.share.personal_links.generate_and_download_links")}
          </div>
        </PreviewPicture>
        <UpsellInline
          feature="contacts"
          organizationId={workspace?.organizationId ?? ""}
          isFormbricksCloud={isFormbricksCloud}
          isOwnerOrManager={isOwnerOrManager}
          variant="footer"
          description={t("workspace.surveys.share.personal_links.upsell_description")}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col justify-between gap-y-4">
      <FormProvider {...form}>
        <div className="flex grow flex-col gap-6">
          {/* Recipients Section */}
          <FormField
            control={form.control}
            name="selectedSegment"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("common.recipients")}</FormLabel>
                <FormControl>
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={publicSegments.length === 0}>
                    <SelectTrigger className="w-full bg-white">
                      <SelectValue
                        placeholder={
                          publicSegments.length === 0
                            ? t("workspace.surveys.share.personal_links.no_segments_available")
                            : t("workspace.surveys.share.personal_links.select_segment")
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {publicSegments.map((segment) => (
                        <SelectItem key={segment.id} value={segment.id}>
                          {segment.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormControl>
                <FormDescription>
                  {t("workspace.surveys.share.personal_links.create_and_manage_segments")}
                </FormDescription>
              </FormItem>
            )}
          />

          {/* Expiry Date Section */}
          <FormField
            control={form.control}
            name="expiryDate"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("workspace.surveys.share.personal_links.expiry_date_optional")}</FormLabel>
                <FormControl>
                  <DatePicker
                    value={field.value ?? null}
                    locale={i18n.resolvedLanguage ?? i18n.language ?? "en-US"}
                    minDate={getTomorrow()}
                    onChange={field.onChange}
                    onClear={() => field.onChange(null)}
                  />
                </FormControl>
                <FormDescription>
                  {t("workspace.surveys.share.personal_links.expiry_date_description")}
                </FormDescription>
              </FormItem>
            )}
          />

          {/* Generate Button */}
          <Button
            onClick={handleGenerateLinks}
            disabled={isButtonDisabled}
            loading={isGenerating}
            className="w-fit">
            <DownloadIcon className="mr-2 size-4" />
            {buttonText}
          </Button>
        </div>
      </FormProvider>
      <DocumentationLinks
        links={[
          {
            title: t("workspace.surveys.share.personal_links.work_with_segments"),
            href: "https://formbricks.com/docs/surveys/website-app-surveys/advanced-targeting#segment-configuration",
          },
        ]}
      />
    </div>
  );
};
