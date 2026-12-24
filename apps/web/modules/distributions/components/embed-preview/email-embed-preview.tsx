"use client";

import { SendIcon } from "lucide-react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { EmailPreviewFrame } from "@/modules/ui/components/email-preview-frame";
import { useEmailEmbed, useSendEmailEmbedPreview } from "../../hooks/use-email-embed";
import type { TDistribution } from "../../lib/api-client";
import { EmbedCard, EmbedCode } from "./embed-code";

interface EmailEmbedPreviewProps {
  surveyId: string;
  distributionId: string;
  /** The signed-in user's address: the To row, and where Send preview goes. */
  userEmail: string;
  status: TDistribution["status"];
}

/**
 * An Email embed's email (the survey's first question, each answer linking to the embed's own link with
 * that answer prefilled), Send preview, and the code to paste into an email tool.
 */
export const EmailEmbedPreview = ({
  surveyId,
  distributionId,
  userEmail,
  status,
}: Readonly<EmailEmbedPreviewProps>) => {
  const { t } = useTranslation();
  const target = { surveyId, distributionId };
  const emailEmbed = useEmailEmbed(target);
  const sendPreview = useSendEmailEmbedPreview(target);
  const fallbackError = t("common.something_went_wrong_please_try_again");
  // A failed render shows its error until a retry renders.
  const isFailed = emailEmbed.isError && !emailEmbed.isFetching;

  const send = async () => {
    try {
      const { emailSent } = await sendPreview.mutateAsync();
      if (emailSent) toast.success(t("workspace.surveys.distributions.editor.preview_email_sent"));
      else toast.error(fallbackError);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, fallbackError));
    }
  };

  return (
    <EmbedCard status={status}>
      <div className="flex justify-end">
        <Button variant="secondary" size="sm" loading={sendPreview.isPending} onClick={() => void send()}>
          <SendIcon aria-hidden="true" />
          {t("workspace.surveys.distributions.editor.send_preview")}
        </Button>
      </div>
      <EmailPreviewFrame
        to={userEmail}
        subject={t("emails.embed_survey_preview_email_subject")}
        html={emailEmbed.data?.html ?? ""}
        loading={emailEmbed.isPending}
        error={isFailed ? getV3ApiErrorMessage(emailEmbed.error, fallbackError) : undefined}
        onRetry={() => void emailEmbed.refetch()}
      />
      {emailEmbed.data && <EmbedCode code={emailEmbed.data.code} className="h-96 overflow-y-auto" />}
    </EmbedCard>
  );
};
