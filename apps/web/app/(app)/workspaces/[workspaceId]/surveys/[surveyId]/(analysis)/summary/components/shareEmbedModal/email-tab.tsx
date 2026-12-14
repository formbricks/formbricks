"use client";

import { CopyIcon, SendIcon } from "lucide-react";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { CodeBlock } from "@/modules/ui/components/code-block";
import { EmailPreviewFrame } from "@/modules/ui/components/email-preview-frame";
import { TabBar } from "@/modules/ui/components/tab-bar";
import { useSurveyEmailEmbed } from "../../hooks/use-survey-email-embed";
import { sendSurveyPreviewEmail } from "../../lib/api-client";

interface EmailTabProps {
  readonly surveyId: string;
  readonly email: string;
}

export const EmailTab = ({ surveyId, email }: EmailTabProps) => {
  const [activeTab, setActiveTab] = useState("preview");
  // Empty until the survey is rendered, which shows the spinner; a failed render shows an error to retry.
  const emailEmbed = useSurveyEmailEmbed(surveyId);
  const emailHtmlPreview = emailEmbed.data?.html ?? "";
  const isEmailEmbedFailed = emailEmbed.isError && !emailEmbed.isFetching;
  const { t } = useTranslation();

  const emailHtml = useMemo(() => {
    if (!emailHtmlPreview) return "";
    return emailHtmlPreview
      .replaceAll("?preview=true&amp;", "?")
      .replaceAll("?preview=true&;", "?")
      .replaceAll("?preview=true", "");
  }, [emailHtmlPreview]);

  const tabs = [
    {
      id: "preview",
      label: t("workspace.surveys.share.send_email.email_preview_tab"),
    },
    {
      id: "embed",
      label: t("workspace.surveys.share.send_email.embed_code_tab"),
    },
  ];

  const sendPreviewEmail = async () => {
    try {
      const { emailSent } = await sendSurveyPreviewEmail(surveyId);
      if (emailSent) {
        toast.success(t("workspace.surveys.share.send_email.email_sent"));
      } else {
        toast.error(t("common.something_went_wrong_please_try_again"));
      }
    } catch (error) {
      if (error instanceof V3ApiError && error.status === 401) {
        toast.error(t("common.not_authenticated"));
        return;
      }
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const renderTabContent = () => {
    if (activeTab === "preview") {
      return (
        <div className="space-y-4 pb-4">
          <EmailPreviewFrame
            to={email || "user@mail.com"}
            subject={t("workspace.surveys.share.send_email.formbricks_email_survey_preview")}
            html={emailHtmlPreview}
            loading={emailEmbed.isPending}
            error={
              isEmailEmbedFailed
                ? getV3ApiErrorMessage(emailEmbed.error, t("common.something_went_wrong_please_try_again"))
                : undefined
            }
            onRetry={() => void emailEmbed.refetch()}
          />
          <Button
            title={t("workspace.surveys.share.send_email.send_preview_email")}
            aria-label={t("workspace.surveys.share.send_email.send_preview_email")}
            onClick={() => sendPreviewEmail()}
            className="shrink-0">
            {t("workspace.surveys.share.send_email.send_preview")}
            <SendIcon />
          </Button>
        </div>
      );
    }

    if (activeTab === "embed") {
      return (
        <div className="space-y-4 pb-4">
          <CodeBlock
            customCodeClass="text-sm h-96 overflow-y-scroll"
            language="html"
            showCopyToClipboard
            noMargin>
            {emailHtml}
          </CodeBlock>
          <Button
            title={t("workspace.surveys.share.send_email.copy_embed_code")}
            aria-label={t("workspace.surveys.share.send_email.copy_embed_code")}
            onClick={async () => {
              if (await copyToClipboard(emailHtml)) {
                toast.success(t("workspace.surveys.share.send_email.embed_code_copied_to_clipboard"));
              } else {
                toast.error(t("workspace.surveys.share.send_email.embed_code_copied_to_clipboard_failed"));
              }
            }}
            className="shrink-0">
            {t("common.copy_code")}
            <CopyIcon />
          </Button>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="flex h-full w-full flex-col gap-y-4">
      <TabBar
        tabs={tabs}
        activeId={activeTab}
        setActiveId={setActiveTab}
        tabStyle="button"
        className="h-10 min-h-10 rounded-md border border-slate-200 bg-slate-100"
      />
      <div className="flex-1">{renderTabContent()}</div>
    </div>
  );
};
