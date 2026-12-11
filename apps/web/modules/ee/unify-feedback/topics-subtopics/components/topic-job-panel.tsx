"use client";

import { useTranslation } from "react-i18next";
import type { TopicProcessingJobZodType } from "@formbricks/api-v3-schemas";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { ProgressBar } from "@/modules/ui/components/progress-bar";
import type { TTopicDraftReview } from "../lib/draft-contract";
import { topicJobLabels } from "../lib/topic-copy";

export const TopicJobPanel = ({
  job,
  canResume,
  onResume,
  isResuming = false,
}: Readonly<{
  job: TopicProcessingJobZodType | TTopicDraftReview["job"];
  canResume: boolean;
  onResume?: () => void;
  isResuming?: boolean;
}>) => {
  const { t } = useTranslation();
  const labels = topicJobLabels(t);
  const discovery = job.phase === "discovery";
  const completed = discovery ? job.discovery_completed_count : job.completed_count;
  const total = discovery ? job.discovery_record_count : job.record_count;
  const processed = discovery ? completed : completed + job.failed_count;
  const pending = Math.max(0, job.record_count - job.completed_count - job.failed_count);
  const paused = job.state === "incomplete" && job.reason === "processing_budget";
  const failedRecoverable =
    job.state === "failed" &&
    (job.reason === "classification_failed" || job.reason === "discovery_failed") &&
    (job.kind === "refresh" || job.kind === "incoming" || job.kind === "weekly");
  const progress = total > 0 ? processed / total : Number(job.state === "completed");
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <h2 className="font-semibold">{labels.kind[job.kind]}</h2>
        <span>{labels.state[job.state]}</span>
      </div>
      <p className="text-sm text-slate-600">
        {discovery
          ? t("workspace.unify.topic_management.discovery_progress", { completed, total })
          : t("workspace.unify.topic_management.classification_progress", { completed, total })}
      </p>
      <progress
        className="sr-only"
        aria-label={t("workspace.unify.topic_management.processing_progress")}
        max={Math.max(1, total)}
        value={Math.min(processed, total)}
      />
      <div aria-hidden="true">
        <ProgressBar progress={progress} barColor="bg-ai-strong" height={2} />
      </div>
      <p className="text-xs text-slate-500">
        {t("workspace.unify.topic_management.coverage", {
          completed: job.completed_count,
          pending,
          failed: job.failed_count,
          excluded: job.excluded_count,
        })}
      </p>
      {job.state !== "completed" && job.state !== "queued" && job.state !== "running" && (
        <Alert variant={job.state === "failed" ? "error" : "warning"} size="small">
          <AlertDescription>
            {paused ? t("workspace.unify.topic_management.budget_paused") : labels.outcome[job.state]}
          </AlertDescription>
        </Alert>
      )}
      {(paused || failedRecoverable) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">
            {t("workspace.unify.topic_management.budget_usage", {
              batches: job.budget.compute_batches,
              limit: job.budget.compute_batch_limit,
              seconds: Math.ceil(job.budget.active_compute_milliseconds / 1000),
              secondsLimit: Math.ceil(job.budget.active_compute_milliseconds_limit / 1000),
            })}
          </p>
          {canResume && onResume && (
            <Button variant="ai-secondary" loading={isResuming} onClick={onResume}>
              {t("workspace.unify.topic_management.resume")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
};
