"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { EyeIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TWorkflowSendEmailActionConfig, WORKFLOW_EMAIL_PREVIEW_LIMITS } from "@formbricks/workflows";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import {
  type TWorkflowEmailPreviewRequest,
  fetchWorkflowEmailPreview,
} from "@/modules/ee/workflows/lib/api-client";
import { workflowKeys } from "@/modules/ee/workflows/lib/query";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/modules/ui/components/dialog";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";
import { EmailPreviewFrame } from "@/modules/ui/components/email-preview-frame";

/** The pause after the last edit before the Preview renders again (the spec's ~300 ms). */
const PREVIEW_DEBOUNCE_MS = 300;
// The Preview endpoint's caps on the names the editor sends, which it answers 400 over.
const { maxLabels, maxLabelLength } = WORKFLOW_EMAIL_PREVIEW_LIMITS;

interface WorkflowEmailPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowId: string;
  /** Who the email goes to, as the frame's To row shows it: an address, or a placeholder in brackets. */
  to: string;
  request: TWorkflowEmailPreviewRequest;
}

/**
 * A Send email step's Preview (ENG-7915): the step's subject and body in its brand kit, rendered on the server
 * (`POST /api/internal/workflows/{workflowId}/email-previews`) with placeholders for its Variables, never a
 * run's data. Renders again ~300 ms after an edit, keeping the email on screen while it does.
 */
export const WorkflowEmailPreviewDialog = ({
  open,
  onOpenChange,
  workflowId,
  to,
  request,
}: Readonly<WorkflowEmailPreviewDialogProps>) => {
  const { t } = useTranslation();
  const debounced = useDebouncedValue(request, PREVIEW_DEBOUNCE_MS);
  const preview = useQuery({
    queryKey: workflowKeys.emailPreview(workflowId, debounced),
    queryFn: ({ signal }) => fetchWorkflowEmailPreview(workflowId, debounced, signal),
    enabled: open,
    placeholderData: keepPreviousData,
    retry: false,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The frame says what it shows (To, Subject, the email), so the dialog has no description. */}
      <DialogContent width="wide" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("common.preview")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <EmailPreviewFrame
            to={to}
            subject={preview.data?.subject ?? ""}
            html={preview.data?.html ?? ""}
            // A render after an edit keeps the previous email on screen instead of a spinner.
            loading={!preview.data && preview.isFetching}
            error={
              preview.isError
                ? getV3ApiErrorMessage(preview.error, t("common.something_went_wrong_please_try_again"))
                : undefined
            }
            onRetry={() => void preview.refetch()}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};

/**
 * The Message card's "Preview" button, under the body, and the dialog it opens. The request is the step's unsaved subject,
 * body and kit, with the editor's names for the tokens in them (`recallSource`), which only become
 * placeholder text.
 */
export const WorkflowEmailPreviewButton = ({
  workflowId,
  to,
  config,
  recallSource,
}: Readonly<{
  workflowId: string;
  to: string;
  config: Pick<TWorkflowSendEmailActionConfig, "subject" | "body" | "brandKitId">;
  recallSource: TEditorRecallSource | undefined;
}>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { subject, body, brandKitId } = config;
  const request = useMemo(
    () => ({
      subject,
      body,
      ...(brandKitId ? { brandKitId } : {}),
      labels: (recallSource?.getRecallItems(`${subject} ${body}`) ?? [])
        .slice(0, maxLabels)
        .map(({ id, label }) => ({ id, label: label.slice(0, maxLabelLength) })),
    }),
    [subject, body, brandKitId, recallSource]
  );

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <EyeIcon />
        {t("common.preview")}
      </Button>
      <WorkflowEmailPreviewDialog
        open={open}
        onOpenChange={setOpen}
        workflowId={workflowId}
        to={to}
        request={request}
      />
    </>
  );
};
