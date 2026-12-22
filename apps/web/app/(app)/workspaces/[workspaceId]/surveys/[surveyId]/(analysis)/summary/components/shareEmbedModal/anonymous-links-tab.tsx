"use client";

import { CirclePlayIcon, CopyIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { DisableLinkModal } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/shareEmbedModal/disable-link-modal";
import { DocumentationLinks } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/shareEmbedModal/documentation-links";
import { saveSingleUseSettings } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/api-client";
import { useSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { ShareSurveyLink } from "@/modules/analysis/components/ShareSurveyLink";
import { useSurveyLinkedCreatives } from "@/modules/ee/creatives/hooks/use-survey-linked-creatives";
import { isDestinationSettingLocked, joinCreativeNames } from "@/modules/ee/creatives/lib/survey-side";
import { generateSingleUseLinks } from "@/modules/survey/list/lib/api-client";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";

interface AnonymousLinksTabProps {
  readonly survey: TSurvey;
  readonly surveyUrl: string;
  readonly publicDomain: string;
  readonly setSurveyUrl: (url: string) => void;
  readonly locale: TUserLocale;
  readonly isReadOnly: boolean;
}

export const AnonymousLinksTab = ({
  survey,
  surveyUrl,
  publicDomain,
  setSurveyUrl,
  locale,
  isReadOnly,
}: AnonymousLinksTabProps) => {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { replaceSurvey } = useSurvey();

  const [isMultiUseLink, setIsMultiUseLink] = useState(!survey.singleUse?.enabled);
  const [isSingleUseLink, setIsSingleUseLink] = useState(survey.singleUse?.enabled ?? false);
  const [singleUseEncryption, setSingleUseEncryption] = useState(survey.singleUse?.isEncrypted ?? false);
  const [numberOfLinks, setNumberOfLinks] = useState<number | string>(1);
  const [customSingleUseId, setCustomSingleUseId] = useState("");
  // A creative's Destination can't use single-use links: while creatives open the survey, the
  // switches that would turn them on stay locked.
  const linkedCreatives = useSurveyLinkedCreatives({ workspaceId: survey.workspaceId, surveyId: survey.id });
  const isSingleUseLocked = isDestinationSettingLocked({ creatives: linkedCreatives, isOn: isSingleUseLink });

  const [disableLinkModal, setDisableLinkModal] = useState<{
    open: boolean;
    type: "multi-use" | "single-use";
    pendingAction: () => Promise<void> | void;
  } | null>(null);

  const resetState = () => {
    const { singleUse } = survey;
    const { enabled, isEncrypted } = singleUse ?? {};

    setIsMultiUseLink(!enabled);
    setIsSingleUseLink(enabled ?? false);
    setSingleUseEncryption(isEncrypted ?? false);
  };

  const updateSingleUseSettings = async (
    isSingleUse: boolean,
    isSingleUseEncryption: boolean
  ): Promise<void> => {
    try {
      const { enabled, isEncrypted, updatedAt } = await saveSingleUseSettings({
        surveyId: survey.id,
        enabled: isSingleUse,
        isEncrypted: isSingleUseEncryption,
      });
      // A survey save from another tab sends the whole survey, these settings included, so it must carry them,
      // exactly as the route stored them.
      replaceSurvey({ ...survey, singleUse: { enabled, isEncrypted }, updatedAt });
      router.refresh();
    } catch {
      toast.error(t("common.something_went_wrong_please_try_again"));
      resetState();
    }
  };

  const handleMultiUseToggle = async (newValue: boolean) => {
    if (newValue) {
      // Turning multi-use on - show confirmation modal if single-use is currently enabled
      if (isSingleUseLink) {
        setDisableLinkModal({
          open: true,
          type: "single-use",
          pendingAction: async () => {
            setIsMultiUseLink(true);
            setIsSingleUseLink(false);
            setSingleUseEncryption(false);
            await updateSingleUseSettings(false, false);
          },
        });
      } else {
        // Single-use is already off, just enable multi-use
        setIsMultiUseLink(true);
        setIsSingleUseLink(false);
        setSingleUseEncryption(false);
        await updateSingleUseSettings(false, false);
      }
    } else {
      // Turning multi-use off - need confirmation and turn single-use on
      setDisableLinkModal({
        open: true,
        type: "multi-use",
        pendingAction: async () => {
          setIsMultiUseLink(false);
          setIsSingleUseLink(true);
          setSingleUseEncryption(true);
          await updateSingleUseSettings(true, true);
        },
      });
    }
  };

  const handleSingleUseToggle = async (newValue: boolean) => {
    if (newValue) {
      // Turning single-use on - turn multi-use off
      setDisableLinkModal({
        open: true,
        type: "multi-use",
        pendingAction: async () => {
          setIsMultiUseLink(false);
          setIsSingleUseLink(true);
          setSingleUseEncryption(true);
          await updateSingleUseSettings(true, true);
        },
      });
    } else {
      // Turning single-use off - show confirmation modal and then turn multi-use on
      setDisableLinkModal({
        open: true,
        type: "single-use",
        pendingAction: async () => {
          setIsMultiUseLink(true);
          setIsSingleUseLink(false);
          setSingleUseEncryption(false);
          await updateSingleUseSettings(false, false);
        },
      });
    }
  };

  const handleSingleUseEncryptionToggle = async (newValue: boolean) => {
    setSingleUseEncryption(newValue);
    await updateSingleUseSettings(true, newValue);
  };

  const handleNumberOfLinksChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value;

    if (inputValue === "") {
      setNumberOfLinks("");
      return;
    }

    const value = Number(inputValue);

    if (!isNaN(value)) {
      setNumberOfLinks(value);
    }
  };

  const handleGenerateLinks = async (count: number) => {
    try {
      const singleUseLinkParams = await generateSingleUseLinks({
        surveyId: survey.id,
        isEncrypted: singleUseEncryption,
        count,
      });

      if (singleUseLinkParams.length) {
        const surveyLinks = singleUseLinkParams.map(({ suId, suToken }) => {
          const url = new URL(surveyUrl);
          url.searchParams.set("suId", suId);
          if (suToken) {
            url.searchParams.set("suToken", suToken);
          }
          return url.toString();
        });

        // Create content with just the links
        const csvContent = surveyLinks.join("\n");

        // Create and download the file
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.setAttribute("href", url);
        link.setAttribute("download", `single-use-links-${survey.id}.csv`);
        link.style.visibility = "hidden";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        return;
      }

      toast.error(t("workspace.surveys.share.anonymous_links.generate_links_error"));
    } catch {
      toast.error(t("workspace.surveys.share.anonymous_links.generate_links_error"));
    }
  };

  const handleCopyCustomSingleUseLink = async () => {
    const trimmedCustomSingleUseId = customSingleUseId.trim();
    if (!trimmedCustomSingleUseId) {
      toast.error(t("workspace.surveys.share.anonymous_links.custom_single_use_id_required"));
      return;
    }

    try {
      const [singleUseLinkParams] = await generateSingleUseLinks({
        surveyId: survey.id,
        isEncrypted: false,
        count: 1,
        singleUseId: trimmedCustomSingleUseId,
      });

      if (!singleUseLinkParams) {
        toast.error(t("workspace.surveys.share.anonymous_links.generate_links_error"));
        return;
      }

      const url = new URL(surveyUrl);
      url.searchParams.set("suId", singleUseLinkParams.suId);
      if (singleUseLinkParams.suToken) {
        url.searchParams.set("suToken", singleUseLinkParams.suToken);
      }

      await navigator.clipboard.writeText(url.toString());
      toast.success(t("common.copied_to_clipboard"));
    } catch {
      toast.error(t("workspace.surveys.share.anonymous_links.generate_links_error"));
    }
  };

  return (
    <>
      <div className="flex h-full flex-col justify-between gap-y-4">
        <div className="flex w-full grow flex-col gap-6">
          <AdvancedOptionToggle
            htmlId="multi-use-link-switch"
            isChecked={isMultiUseLink}
            onToggle={handleMultiUseToggle}
            disabled={isSingleUseLocked}
            title={t("workspace.surveys.share.anonymous_links.multi_use_link")}
            description={t("workspace.surveys.share.anonymous_links.multi_use_link_description")}
            customContainerClass="pl-1 pr-0 py-0"
            childBorder>
            <div className="flex w-full flex-col gap-4 overflow-hidden bg-white p-4">
              <ShareSurveyLink
                survey={survey}
                surveyUrl={surveyUrl}
                publicDomain={publicDomain}
                setSurveyUrl={setSurveyUrl}
                locale={locale}
                isReadOnly={isReadOnly}
              />

              <div className="w-full">
                <Alert variant="info" size="default" alertRole="status">
                  <AlertTitle>
                    {t("workspace.surveys.share.anonymous_links.multi_use_powers_other_channels_title")}
                  </AlertTitle>
                  <AlertDescription>
                    {t("workspace.surveys.share.anonymous_links.multi_use_powers_other_channels_description")}
                  </AlertDescription>
                </Alert>
              </div>
            </div>
          </AdvancedOptionToggle>

          <AdvancedOptionToggle
            htmlId="single-use-link-switch"
            isChecked={isSingleUseLink}
            onToggle={handleSingleUseToggle}
            disabled={isSingleUseLocked}
            title={t("workspace.surveys.share.anonymous_links.single_use_link")}
            description={
              isSingleUseLocked
                ? t("workspace.creatives.survey_side.single_use_locked", {
                    creatives: joinCreativeNames(linkedCreatives, i18n.language),
                  })
                : t("workspace.surveys.share.anonymous_links.single_use_link_description")
            }
            customContainerClass="pl-1 pr-0 py-0"
            childBorder>
            <div className="flex w-full flex-col gap-4 bg-white p-4">
              <AdvancedOptionToggle
                htmlId="single-use-encryption-switch"
                isChecked={singleUseEncryption}
                onToggle={handleSingleUseEncryptionToggle}
                title={t("workspace.surveys.share.anonymous_links.url_encryption_label")}
                description={t("workspace.surveys.share.anonymous_links.url_encryption_description")}
                customContainerClass="pl-1 pr-0 py-0"
              />

              {!singleUseEncryption ? (
                <div className="flex w-full flex-col gap-4">
                  <Alert variant="info" size="default">
                    <AlertTitle>
                      {t("workspace.surveys.share.anonymous_links.custom_single_use_id_title")}
                    </AlertTitle>
                    <AlertDescription>
                      {t("workspace.surveys.share.anonymous_links.custom_single_use_id_description")}
                    </AlertDescription>
                  </Alert>

                  <div className="grid w-full grid-cols-6 items-center gap-2">
                    <Input
                      className="col-span-5 bg-white focus:border focus:border-slate-900"
                      value={customSingleUseId}
                      onChange={(event) => setCustomSingleUseId(event.target.value)}
                      placeholder={t(
                        "workspace.surveys.share.anonymous_links.custom_single_use_id_placeholder"
                      )}
                    />

                    <Button
                      variant="secondary"
                      disabled={!customSingleUseId.trim()}
                      onClick={handleCopyCustomSingleUseLink}
                      className="col-span-1 gap-1 text-sm">
                      {t("common.copy")}
                      <CopyIcon />
                    </Button>
                  </div>
                </div>
              ) : null}

              {singleUseEncryption && (
                <div className="flex w-full flex-col gap-2">
                  <h3 className="text-sm font-medium text-slate-900">
                    {t("workspace.surveys.share.anonymous_links.number_of_links_label")}
                  </h3>

                  <div className="flex w-full flex-col gap-2">
                    <div className="flex w-full items-center gap-2">
                      <div className="w-32">
                        <Input
                          type="number"
                          max={5000}
                          min={1}
                          className="bg-white focus:border focus:border-slate-900"
                          value={numberOfLinks}
                          onChange={handleNumberOfLinksChange}
                        />
                      </div>

                      <Button
                        variant="default"
                        onClick={() => handleGenerateLinks(Number(numberOfLinks) || 1)}
                        disabled={Number(numberOfLinks) < 1 || Number(numberOfLinks) > 5000}>
                        <div className="flex items-center gap-2">
                          <CirclePlayIcon className="size-3.5 shrink-0 text-slate-50" />
                        </div>

                        <span className="text-sm text-slate-50">
                          {t("workspace.surveys.share.anonymous_links.generate_and_download_links")}
                        </span>
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </AdvancedOptionToggle>
        </div>

        <DocumentationLinks
          links={[
            {
              title: t("workspace.surveys.share.anonymous_links.single_use_links"),
              href: "https://formbricks.com/docs/surveys/link-surveys/single-use-links",
            },
            {
              title: t("workspace.surveys.share.anonymous_links.data_prefilling"),
              href: "https://formbricks.com/docs/surveys/link-surveys/data-prefilling",
            },
            {
              title: t("workspace.surveys.share.anonymous_links.source_tracking"),
              href: "https://formbricks.com/docs/surveys/link-surveys/source-tracking",
            },
            {
              title: t("workspace.surveys.share.anonymous_links.custom_start_point"),
              href: "https://formbricks.com/docs/surveys/link-surveys/start-at-block",
            },
          ]}
        />
      </div>
      {disableLinkModal && (
        <DisableLinkModal
          open={disableLinkModal.open}
          onOpenChange={() => setDisableLinkModal(null)}
          type={disableLinkModal.type}
          onDisable={() => {
            void disableLinkModal.pendingAction();
            setDisableLinkModal(null);
          }}
        />
      )}
    </>
  );
};
