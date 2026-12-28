"use client";

import { useTranslation } from "react-i18next";
import { useOrganization } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { cn } from "@/lib/cn";
import { getReportingTimeZone } from "@/lib/date-ranges";
import { RunBadgeTick } from "@/modules/ee/workflows/components/runs/run-badge-tick";
import { formatCallerIp } from "@/modules/ee/workflows/lib/caller-ip";
import {
  getWorkflowRunQueuedReasonText,
  getWorkflowRunStatusBadge,
} from "@/modules/ee/workflows/lib/display";
import { getRunValueClassName } from "@/modules/ee/workflows/lib/run-display";
import { formatStartedAt } from "@/modules/ee/workflows/lib/runs-view";
import { getRunScheduleSummary } from "@/modules/ee/workflows/lib/schedule-display";
import { Badge } from "@/modules/ui/components/badge";

interface RunSummarySectionProps {
  /** The fetched detail adds the caller IP and the trigger payload (a Schedule run's time zone). */
  run: Parameters<typeof getRunScheduleSummary>[0] & { callerIp?: string | null };
  locale: string;
}

// Status, start, caller and run id (mock screens 7–9). Renders from the list row for an instant
// paint, then from fetched detail (which adds the caller IP) once available.
export const RunSummarySection = ({ run, locale }: Readonly<RunSummarySectionProps>) => {
  const { t } = useTranslation();
  const { organization } = useOrganization();
  const timeZone = getReportingTimeZone(organization?.displayTimeZone);
  const statusBadge = getWorkflowRunStatusBadge(run.status, t);
  // A Test run is started from the editor; a Webhook run by whoever called the Secret URL.
  // A run with no caller IP at all (a response run) shows no Caller; a stored one is shown compactly.
  const callerIp = run.callerIp ? formatCallerIp(run.callerIp) : null;
  const callerIpText =
    callerIp?.kind === "unknown" ? t("workspace.workflows.run_caller_unknown") : (callerIp?.text ?? null);
  const caller = run.isDryRun ? t("workspace.workflows.run_caller_editor_test") : callerIpText;
  const queuedReason = getWorkflowRunQueuedReasonText(run.queuedReason, "long", t);
  // A Schedule run shows its scheduled time beside the time it started, always (spec 5.4); a skipped
  // firing never started, so it has only the scheduled time.
  const schedule = getRunScheduleSummary(run, t, locale);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="text-slate-500">{t("common.status")}</span>
        <Badge
          text={statusBadge.label}
          type={statusBadge.type}
          size="tiny"
          icon={statusBadge.tick ? <RunBadgeTick tick={statusBadge.tick} /> : undefined}
        />
      </div>
      <dl className="grid grid-cols-3 gap-3">
        {schedule.scheduledAt ? (
          <div>
            <dt className="text-xs text-slate-500">{t("workspace.workflows.run_scheduled_time")}</dt>
            <dd className={cn("text-xs text-slate-800", getRunValueClassName("text"))}>
              {schedule.scheduledAt}
            </dd>
          </div>
        ) : null}
        {run.status === "skipped" ? null : (
          <div>
            <dt className="text-xs text-slate-500">{t("workspace.workflows.run_started")}</dt>
            <dd className={cn("text-xs text-slate-800", getRunValueClassName("text"))}>
              {run.startedAt ? formatStartedAt(run.startedAt, locale, timeZone) : t("common.not_set")}
            </dd>
          </div>
        )}
        {caller ? (
          <div>
            <dt className="text-xs text-slate-500">{t("workspace.workflows.run_caller")}</dt>
            <dd className={cn("font-mono text-xs text-slate-800", getRunValueClassName("text"))}>{caller}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-xs text-slate-500">{t("workspace.workflows.run_id")}</dt>
          <dd className={cn("text-xs text-slate-800", getRunValueClassName("id"))}>{run.id}</dd>
        </div>
      </dl>
      {queuedReason ? (
        <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">{queuedReason}</p>
      ) : null}
      {schedule.note ? (
        <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">{schedule.note}</p>
      ) : null}
      {schedule.testRunNote ? <p className="text-xs text-slate-500">{schedule.testRunNote}</p> : null}
      {run.error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{run.error}</p> : null}
    </section>
  );
};
