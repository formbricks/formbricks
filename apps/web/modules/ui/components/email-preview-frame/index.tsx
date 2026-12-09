"use client";

import { type SyntheticEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCspNonce } from "@/lib/csp/nonce";
import { Alert, AlertButton, AlertTitle } from "@/modules/ui/components/alert";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { buildEmailPreviewDocument } from "./preview-document";

const MIN_FRAME_HEIGHT = 560;

interface EmailPreviewFrameProps {
  /** The address shown in the To row. */
  readonly to: string;
  readonly subject: string;
  /** The email as the server renders it for sending; never markup drawn in React. Empty shows the spinner. */
  readonly html: string;
  readonly loading?: boolean;
  /** The message of a failed render; shown instead of the email. */
  readonly error?: string;
  /** Offered as a Retry button on the error. */
  readonly onRetry?: () => void;
}

/**
 * A mail-client frame (window dots, To and Subject rows) around a server-rendered email. The email shows in
 * one titled, sandboxed frame that grows to its height, is skipped by Tab and has nothing interactive inside.
 */
export const EmailPreviewFrame = ({ to, subject, html, loading, error, onRetry }: EmailPreviewFrameProps) => {
  // The labels keep the Share email tab's keys, so every locale shows the frame it showed before.
  const { t } = useTranslation();
  const nonce = useCspNonce();
  const previewDocument = useMemo(() => buildEmailPreviewDocument(html, nonce), [html, nonce]);
  const [frameHeight, setFrameHeight] = useState(MIN_FRAME_HEIGHT);

  // A new preview document starts at the minimum height until its frame loads and is measured.
  const [measuredDocument, setMeasuredDocument] = useState(previewDocument);
  if (measuredDocument !== previewDocument) {
    setMeasuredDocument(previewDocument);
    setFrameHeight(MIN_FRAME_HEIGHT);
  }

  const handleFrameLoad = (event: SyntheticEvent<HTMLIFrameElement>) => {
    const { contentDocument } = event.currentTarget;
    if (!contentDocument) return;
    setFrameHeight(
      Math.max(
        contentDocument.body.scrollHeight,
        contentDocument.documentElement.scrollHeight,
        MIN_FRAME_HEIGHT
      )
    );
  };

  const renderEmail = () => {
    if (error) {
      return (
        <Alert variant="error" size="small" className="mt-2">
          <AlertTitle>{error}</AlertTitle>
          {onRetry && <AlertButton onClick={onRetry}>{t("common.retry")}</AlertButton>}
        </Alert>
      );
    }
    if (loading || !previewDocument) return <LoadingSpinner />;
    return (
      <iframe
        className="mt-2 w-full rounded-md border-0 bg-white"
        data-testid="email-preview-frame"
        onLoad={handleFrameLoad}
        sandbox="allow-same-origin"
        srcDoc={previewDocument}
        style={{ height: `${frameHeight}px` }}
        tabIndex={-1}
        title={t("workspace.surveys.share.send_email.email_preview_tab")}
      />
    );
  };

  return (
    <div
      className="flex-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-4"
      data-testid="email-preview-shell">
      <div className="mb-6 flex gap-2">
        <div className="size-3 rounded-full bg-red-500" />
        <div className="size-3 rounded-full bg-amber-500" />
        <div className="size-3 rounded-full bg-emerald-500" />
      </div>
      <div>
        <div className="mb-2 border-b border-slate-200 pb-2 text-sm">
          {t("workspace.surveys.share.send_email.email_to_label")} : {to}
        </div>
        <div className="border-b border-slate-200 pb-2 text-sm">
          {t("workspace.surveys.share.send_email.email_subject_label")} : {subject}
        </div>
        <div>{renderEmail()}</div>
      </div>
    </div>
  );
};
