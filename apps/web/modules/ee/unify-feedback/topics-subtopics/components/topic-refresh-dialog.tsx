"use client";

import { RefreshCwIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AiIcon } from "@/modules/ui/components/ai";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { estimateTopicProcessingDuration } from "../lib/processing-estimate";

/** Confirms a Refresh and sets expectations: what it does, how long it roughly takes, what stays usable. */
export const TopicRefreshDialog = ({
  recordCount,
  isStarting,
  onConfirm,
  onClose,
}: Readonly<{
  /** The dataset's open text feedback records, which a Refresh reads. */
  recordCount: number;
  isStarting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}>) => {
  const { t } = useTranslation();
  const estimate = estimateTopicProcessingDuration(recordCount);
  const duration =
    estimate.unit === "minutes"
      ? t("workspace.unify.topic_management.duration_minutes", { count: estimate.count })
      : t("workspace.unify.topic_management.duration_hours", { count: estimate.count });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isStarting) onClose();
      }}>
      <DialogContent width="narrow" disableCloseOnOutsideClick={isStarting}>
        <DialogHeader>
          <RefreshCwIcon aria-hidden="true" />
          <DialogTitle>{t("workspace.unify.topic_management.refresh_topics")}</DialogTitle>
          <DialogDescription>
            {t("workspace.unify.topic_management.refresh_dialog_description")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm text-slate-700">
          <p>
            {t("workspace.unify.topic_management.refresh_dialog_body", {
              count: recordCount.toLocaleString(),
            })}
          </p>
          <p>{t("workspace.unify.topic_management.refresh_dialog_estimate", { duration })}</p>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={isStarting} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" variant="ai-primary" loading={isStarting} onClick={onConfirm}>
            <AiIcon tone="ai-light" />
            {t("workspace.unify.topic_management.refresh_topics")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
