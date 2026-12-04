"use client";

import { HistoryIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TWorkflowRunListItem } from "@formbricks/workflows";
import { cn } from "@/lib/cn";
import {
  WorkflowPanelCollapseButton,
  WorkflowPanelPill,
} from "@/modules/ee/workflows/components/workflow-side-panel";
import {
  getWorkflowRunQueuedReasonText,
  getWorkflowRunStatusBadge,
} from "@/modules/ee/workflows/lib/display";
import { type TRunsViewKind, formatRunTime } from "@/modules/ee/workflows/lib/runs-view";
import { getRunScheduleNote } from "@/modules/ee/workflows/lib/schedule-display";
import { Button } from "@/modules/ui/components/button";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { TestRunFlask } from "./test-run-flask";

interface RunsListPanelProps {
  locale: string;
  onCollapsedChange: (isCollapsed: boolean) => void;
  kind: TRunsViewKind;
  onKindChange: (kind: TRunsViewKind) => void;
  runs: TWorkflowRunListItem[];
  isLoadingRuns: boolean;
  hasMoreRuns: boolean;
  isLoadingMoreRuns: boolean;
  onLoadMoreRuns: () => void;
  shownRunId: string | null;
  onShowRun: (runId: string) => void;
}

/** The workflow's runs, newest first: its Runs, or its Test runs. */
const RunsListSection = (props: Readonly<RunsListPanelProps>) => {
  const { t } = useTranslation();
  return (
    <section className="flex min-h-0 flex-col gap-2">
      {/* Two lists, named after the glossary's terms: Runs, and Test runs. */}
      <span id="workflow-runs-kind-toggle-label" className="sr-only">
        {t("workspace.workflows.runs_filter")}
      </span>
      <TabToggle
        id="workflow-runs-kind"
        value={props.kind}
        onChange={props.onKindChange}
        options={[
          { value: "runs", label: t("common.runs") },
          { value: "test", label: t("workspace.workflows.runs_filter_test_runs") },
        ]}
      />
      {props.isLoadingRuns ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12 w-full rounded-md" />
          <Skeleton className="h-12 w-full rounded-md" />
        </div>
      ) : null}
      {!props.isLoadingRuns && props.runs.length === 0 ? (
        <p className="text-xs text-slate-500">
          {props.kind === "test"
            ? t("workspace.workflows.runs_none_yet_test")
            : t("workspace.workflows.runs_none_yet")}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1" data-testid="workflow-run-list">
        {props.runs.map((run) => (
          <li key={run.id}>
            <RunListRow
              run={run}
              locale={props.locale}
              isShown={run.id === props.shownRunId}
              onShow={props.onShowRun}
            />
          </li>
        ))}
      </ul>
      {props.hasMoreRuns ? (
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          loading={props.isLoadingMoreRuns}
          onClick={props.onLoadMoreRuns}>
          {t("common.load_more")}
        </Button>
      ) : null}
    </section>
  );
};

/**
 * The Runs view's left panel (review point 1), named like its tab: the runs, live and Test, to click
 * through while the canvas stays. Testing starts from the header's Test popover (WorkflowTestForm).
 * Collapsed, it is a pill on the canvas (RunsListPill).
 */
export const RunsListPanel = (props: Readonly<RunsListPanelProps>) => {
  const { t } = useTranslation();
  return (
    <aside className="flex min-h-0 w-[320px] shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
      <header className="flex shrink-0 items-center gap-2 border-b border-slate-200 py-2 pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{t("common.runs")}</h2>
        <WorkflowPanelCollapseButton side="left" onCollapse={() => props.onCollapsedChange(true)} />
      </header>
      <div className="scroll-bar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <RunsListSection {...props} />
      </div>
    </aside>
  );
};

/**
 * A run's dot: green once completed, red when failed, amber while running, grey while queued or canceled,
 * hollow for a Schedule firing that started no run.
 */
const RUN_STATUS_DOT: Record<TWorkflowRunListItem["status"], string> = {
  completed: "bg-emerald-500",
  failed: "bg-red-500",
  running: "bg-amber-400",
  queued: "bg-slate-300",
  canceled: "bg-slate-300",
  skipped: "border border-slate-400 bg-white",
};

const RUN_STATUS_PILL: Record<TWorkflowRunListItem["status"], "success" | "error" | "gray"> = {
  completed: "success",
  failed: "error",
  running: "gray",
  queued: "gray",
  canceled: "gray",
  skipped: "gray",
};

const RunListRow = ({
  run,
  locale,
  isShown,
  onShow,
}: Readonly<{
  run: TWorkflowRunListItem;
  locale: string;
  isShown: boolean;
  onShow: (runId: string) => void;
}>) => {
  const { t } = useTranslation();
  const status = getWorkflowRunStatusBadge(run.status, t);
  const queuedReason = getWorkflowRunQueuedReasonText(run.queuedReason, "short", t);
  const scheduleNote = getRunScheduleNote(run, "short", t, locale);
  // A skipped firing never started: its row shows when it was due.
  const shownTime = run.status === "skipped" && run.scheduledAt ? run.scheduledAt : run.createdAt;
  return (
    <button
      type="button"
      onClick={() => onShow(run.id)}
      aria-current={isShown}
      className={cn(
        "grid w-full grid-cols-[8px_1fr_auto] items-center gap-x-2.5 gap-y-0.5 rounded-md px-2.5 py-2 text-left hover:bg-slate-50",
        // Selected like the test response picker's rows: a plain slate fill, no coloured frame.
        isShown && "bg-slate-100 hover:bg-slate-100"
      )}>
      <span className={cn("size-2 rounded-full", RUN_STATUS_DOT[run.status])} aria-hidden="true" />
      <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-slate-800">
        <span className="truncate">{status.label}</span>
        {run.isDryRun ? <TestRunFlask /> : null}
      </span>
      <time className="text-xs text-slate-500" dateTime={shownTime}>
        {formatRunTime(shownTime, locale)}
      </time>
      {queuedReason ? (
        <span className="col-start-2 col-end-4 truncate text-xs text-slate-500">{queuedReason}</span>
      ) : null}
      {scheduleNote ? (
        <span className="col-start-2 col-end-4 truncate text-xs text-slate-500">{scheduleNote}</span>
      ) : null}
      {run.error ? (
        <span className="col-start-2 col-end-4 truncate text-xs text-red-600">{run.error}</span>
      ) : null}
    </button>
  );
};

/** The collapsed left panel: a pill at the run canvas's top-left, "Runs" with the shown run's result. */
export const RunsListPill = ({
  shownRun,
  onExpand,
}: Readonly<{ shownRun: TWorkflowRunListItem | null; onExpand: () => void }>) => {
  const { t } = useTranslation();
  const status = shownRun ? RUN_STATUS_PILL[shownRun.status] : undefined;
  return (
    <WorkflowPanelPill
      side="left"
      icon={
        <span className="flex size-7 items-center justify-center rounded-md bg-slate-100 text-slate-600">
          <HistoryIcon className="size-4" aria-hidden="true" />
        </span>
      }
      label={t("common.runs")}
      status={status}
      onExpand={onExpand}
    />
  );
};
