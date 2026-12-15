"use client";

import { SendIcon } from "lucide-react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { EmailPreviewFrame } from "@/modules/ui/components/email-preview-frame";
import type { TBrandKitEmailDraft } from "../../email-style";
import { useSendBrandKitTestEmail } from "../../hooks/use-brand-kit-email-preview";
import type { TBrandKitEmailPreview } from "../../lib/api-client";

interface EmailPreviewColumnProps {
  organizationId: string;
  brandKitId: string;
  /** The signed-in user's address: the To row, and where the test email goes. */
  userEmail: string;
  draft: TBrandKitEmailDraft;
  preview: {
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  /** The last rendered email, kept through a failed render: its subject stays in the Subject row. */
  rendered: TBrandKitEmailPreview | undefined;
}

/**
 * The Email tab's right-hand column: the sample email in the unsaved draft's style, and "Send test email",
 * which sends that draft to the signed-in user only.
 */
export const EmailPreviewColumn = ({
  organizationId,
  brandKitId,
  userEmail,
  draft,
  preview,
  rendered,
}: Readonly<EmailPreviewColumnProps>) => {
  const { t } = useTranslation();
  const sendTest = useSendBrandKitTestEmail({ organizationId, brandKitId });
  // A failed render shows its error until a retry renders; a refetch keeps the previous email meanwhile.
  const isFailed = preview.isError && !preview.isFetching;

  const handleSendTest = async () => {
    try {
      const { emailSent } = await sendTest.mutateAsync(draft);
      if (emailSent) toast.success(t("workspace.settings.general.test_email_sent_successfully"));
      else toast.error(t("common.something_went_wrong_please_try_again"));
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex justify-end">
        <Button
          type="button"
          // White on the gray preview column, sending or not.
          variant="outline"
          size="sm"
          loading={sendTest.isPending}
          onClick={() => void handleSendTest()}>
          <SendIcon aria-hidden="true" />
          {t("common.send_test_email")}
        </Button>
      </div>
      <EmailPreviewFrame
        to={userEmail}
        subject={rendered?.subject ?? ""}
        html={rendered?.html ?? ""}
        loading={preview.isPending}
        error={
          isFailed
            ? getV3ApiErrorMessage(preview.error, t("common.something_went_wrong_please_try_again"))
            : undefined
        }
        onRetry={() => void preview.refetch()}
      />
    </div>
  );
};
