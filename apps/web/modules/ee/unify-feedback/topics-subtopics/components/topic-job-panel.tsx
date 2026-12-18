"use client";

import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TopicProcessingJobZodType } from "@formbricks/api-v3-schemas";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { ProgressBar } from "@/modules/ui/components/progress-bar";
import {
  type TTopicJob,
  type TTopicJobNotice,
  getTopicJobProcessedRecords,
  getTopicJobProgress,
  getTopicJobStatus,
} from "../lib/job-status";
import { topicJobLabels } from "../lib/topic-copy";

/** Queued gray, processing green, done green, needs attention yellow, failed red. */
const STATE_BADGE: Record<TopicProcessingJobZodType["state"], "gray" | "success" | "warning" | "error"> = {
  queued: "gray",
  running: "success",
  completed: "success",
  stale: "warning",
  incomplete: "warning",
  unsupported: "warning",
  failed: "error",
};

export const TopicJobPanel = ({
  job,
  canResume,
  onResume,
  isResuming = false,
  onDismiss,
  needsRebuild = false,
  onRebuild,
  canRebuild = false,
  isRebuilding = false,
}: Readonly<{
  job: TTopicJob;
  canResume: boolean;
  onResume?: () => void;
  isResuming?: boolean;
  /** Hides an ended job's card. Not offered while the job is queued or running. */
  onDismiss?: () => void;
  /** Drafts only: the draft is out of date and must be built again before it can be applied. */
  needsRebuild?: boolean;
  /** Drafts only: the way out when Resume isn't possible (a failed or out-of-date draft). */
  onRebuild?: () => void;
  canRebuild?: boolean;
  isRebuilding?: boolean;
}>) => {
  const { t } = useTranslation();
  const labels = topicJobLabels(t);
  const { shownState, resumable, needsDraftRebuild, unfinished, notice } = getTopicJobStatus(
    job,
    needsRebuild
  );
  const rebuildable = Boolean(onRebuild) && needsDraftRebuild;
  const notices: Record<TTopicJobNotice, string> = {
    draft_out_of_date: t("workspace.unify.topic_management.draft_out_of_date"),
    draft_records_unfinished: t("workspace.unify.topic_management.draft_records_unfinished", {
      count: unfinished,
    }),
    budget_paused: t("workspace.unify.topic_management.budget_paused"),
    records_unfinished: t("workspace.unify.topic_management.records_unfinished", {
      count: unfinished,
      retry: resumable ? "resume" : "refresh",
    }),
    records_unfinished_unknown: t("workspace.unify.topic_management.records_unfinished_unknown"),
    outcome: labels.outcome[shownState],
  };
  const progress = getTopicJobProgress(job);
  const total = job.record_count;
  // The bar weighs in the discovery sample; the label counts only records actually sorted.
  const processed = getTopicJobProcessedRecords(job);
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <h2 className="font-semibold">{labels.kind[job.kind]}</h2>
        <div className="flex items-center gap-1">
          <Badge text={labels.state[shownState]} type={STATE_BADGE[shownState]} size="tiny" />
          {onDismiss && job.state !== "queued" && job.state !== "running" && (
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label={t("workspace.unify.topic_management.dismiss")}
              onClick={onDismiss}>
              <XIcon />
            </Button>
          )}
        </div>
      </div>
      <p className="text-sm text-slate-600">
        {t("workspace.unify.topic_management.records_progress", { processed, total })}
      </p>
      <progress
        className="sr-only"
        aria-label={t("workspace.unify.topic_management.processing_progress")}
        max={Math.max(1, total)}
        value={processed}
      />
      <div aria-hidden="true">
        <ProgressBar progress={progress} barColor="bg-ai-strong" height={2} />
      </div>
      {shownState !== "completed" && shownState !== "queued" && shownState !== "running" && (
        <Alert variant={shownState === "failed" ? "error" : "warning"} size="small">
          <AlertDescription>{notices[notice]}</AlertDescription>
        </Alert>
      )}
      {(resumable || rebuildable) && (
        <div className="flex justify-end">
          {resumable && canResume && onResume && (
            <Button variant="ai-secondary" loading={isResuming} onClick={onResume}>
              {t("workspace.unify.topic_management.resume")}
            </Button>
          )}
          {rebuildable && (
            <Button variant="ai-secondary" disabled={!canRebuild} loading={isRebuilding} onClick={onRebuild}>
              {t("workspace.unify.topic_management.rebuild")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
};
