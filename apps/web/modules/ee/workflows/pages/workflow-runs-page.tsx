"use client";

import { useAtom, useSetAtom, useStore } from "jotai";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { RunsListPanel, RunsListPill } from "@/modules/ee/workflows/components/runs/runs-list-panel";
import { RunsStepPanel, RunsStepPill } from "@/modules/ee/workflows/components/runs/runs-step-panel";
import { WorkflowRunCanvas } from "@/modules/ee/workflows/components/runs/workflow-run-canvas";
import { WorkflowAlert } from "@/modules/ee/workflows/components/workflow-alert";
import { useRunsViewSelection } from "@/modules/ee/workflows/hooks/use-runs-view-selection";
import { useStoredTestPayload } from "@/modules/ee/workflows/hooks/use-stored-test-payload";
import { useWorkflowBuilder } from "@/modules/ee/workflows/hooks/use-workflow-builder";
import { useWorkflowRun } from "@/modules/ee/workflows/hooks/use-workflow-run";
import { useWorkflowRunDefinition } from "@/modules/ee/workflows/hooks/use-workflow-run-definition";
import { useWorkflowRuns } from "@/modules/ee/workflows/hooks/use-workflow-runs";
import { getWorkflowApiErrorMessage } from "@/modules/ee/workflows/lib/api-error";
import { type TRunDetailRow, toRunDetailRows } from "@/modules/ee/workflows/lib/run-detail-rows";
import {
  type TRunsViewKind,
  getTestInputKind,
  pickRunGraph,
  resolveShownRunId,
  toRunsViewListFilters,
} from "@/modules/ee/workflows/lib/runs-view";
import { workflowAtom } from "@/modules/ee/workflows/state/editor";
import {
  isRunsListCollapsedAtom,
  openTestFormAtom,
  testRunToShowAtom,
} from "@/modules/ee/workflows/state/test-run";
import type { TWorkflowRunDetail } from "@/modules/ee/workflows/types";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { useTrackWorkflowSurface } from "../hooks/use-track-workflow-surface";

const RUNS_PER_PAGE = 20;

interface WorkflowRunsPageProps {
  workspaceId: string;
  workflowId: string;
  isReadOnly: boolean;
}

/**
 * A workflow's Runs view (review point 1, option A): the run on a read-only canvas of the graph it
 * ran, in the middle; on the left the test input and the list of runs, to click through while the
 * canvas stays; on the right the selected step's part of the run, or the run's summary. The shown run
 * and step live in the URL (`?run=`, `?step=`), so a run can be linked and the Editor can open one.
 */
export const WorkflowRunsPage = ({
  workspaceId,
  workflowId,
  isReadOnly,
}: Readonly<WorkflowRunsPageProps>) => {
  useTrackWorkflowSurface("workflow_runs", { workflowId });
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const { urlRunId, selectedStepId, showRun, selectStep } = useRunsViewSelection();

  // The draft: what a Test run runs, and which test input the trigger takes. The editor store keeps it
  // across the Editor and Runs tabs, so it is only fetched when Runs is opened first: hydrating again
  // would rebuild the editor's state under the Editor tab.
  const store = useStore();
  const [needsDraft] = useState(() => store.get(workflowAtom)?.id !== workflowId);
  const builder = useWorkflowBuilder({ workspaceId, workflowId, isReadOnly, loadOnMount: needsDraft });
  const [, setStoredPayload] = useStoredTestPayload(workflowId);

  // A Test run waiting to be shown opens on Test runs, the list it's in.
  const [kind, setKind] = useState<TRunsViewKind>(() => (store.get(testRunToShowAtom) ? "test" : "runs"));
  const [isLeftCollapsed, setLeftCollapsed] = useAtom(isRunsListCollapsedAtom);
  const openTestForm = useSetAtom(openTestFormAtom);
  const [isRightCollapsed, setRightCollapsed] = useState(false);

  const runsQuery = useWorkflowRuns({
    workspaceId,
    limit: RUNS_PER_PAGE,
    filters: toRunsViewListFilters(workflowId, kind),
  });
  const shownRunId = resolveShownRunId(urlRunId, runsQuery.runs);
  const runQuery = useWorkflowRun({ runId: shownRunId });
  const runGraphQuery = useWorkflowRunDefinition({ workflowId, runId: shownRunId });

  // A Test run that came back from "Run test" and was not shown yet is the one to look at: one that
  // finished before this page mounted, or one that finishes while it is open.
  useEffect(() => {
    const takeTestRunToShow = () => {
      const runId = store.get(testRunToShowAtom);
      if (runId) store.set(testRunToShowAtom, null);
      return runId;
    };
    // It's listed under Test runs: switch to that list so it shows selected there. Also on mount, for a
    // run that came back between the first render's read and this effect.
    const showTestRun = (runId: string) => {
      setKind("test");
      showRun(runId);
    };
    const waiting = takeTestRunToShow();
    if (waiting) showTestRun(waiting);
    return store.sub(testRunToShowAtom, () => {
      const runId = takeTestRunToShow();
      if (runId) showTestRun(runId);
    });
  }, [store, showRun]);

  const graph =
    shownRunId === null
      ? { definition: builder.definition, isCurrentDraft: false }
      : pickRunGraph({
          runDefinition: runGraphQuery.data?.definition ?? null,
          source: runGraphQuery.data?.source ?? null,
          draft: builder.definition,
        });
  const run = runQuery.data;
  const rows = useMemo(
    () => (run && graph.definition ? toRunDetailRows(run, graph.definition) : null),
    [run, graph.definition]
  );

  const triggerKind = getTestInputKind(builder.definition);
  const canTest = !isReadOnly && builder.workflow?.status !== "archived" && triggerKind !== "none";

  const useAsTestInput = (payload: Record<string, unknown>) => {
    setStoredPayload(JSON.stringify(payload, null, 2));
    // Opens the Test popover on it, with "Run test" focused.
    openTestForm();
    toast.success(t("workspace.workflows.runs_used_as_test_input"));
  };

  const isGraphLoading =
    runsQuery.isLoading || (shownRunId !== null && (runGraphQuery.isPending || builder.isLoading));

  return (
    <div className="flex min-h-0 flex-1 gap-3">
      {isLeftCollapsed ? null : (
        <RunsListPanel
          locale={locale}
          onCollapsedChange={setLeftCollapsed}
          kind={kind}
          onKindChange={setKind}
          runs={runsQuery.runs}
          isLoadingRuns={runsQuery.isLoading}
          hasMoreRuns={runsQuery.hasNextPage}
          isLoadingMoreRuns={runsQuery.isFetchingNextPage}
          onLoadMoreRuns={() => void runsQuery.fetchNextPage()}
          shownRunId={shownRunId}
          onShowRun={showRun}
        />
      )}
      <RunsCanvasSection
        locale={locale}
        isLoading={isGraphLoading}
        error={runGraphQuery.error}
        definition={graph.definition}
        run={run}
        rows={rows}
        selectedStepId={selectedStepId}
        onSelectStep={selectStep}
        leftPill={
          isLeftCollapsed ? (
            <RunsListPill
              shownRun={runsQuery.runs.find((listed) => listed.id === shownRunId) ?? null}
              onExpand={() => setLeftCollapsed(false)}
            />
          ) : null
        }
        onExpandRight={isRightCollapsed ? () => setRightCollapsed(false) : null}
      />
      {isRightCollapsed ? null : (
        <RunsStepPanel
          workspaceId={workspaceId}
          workflowId={workflowId}
          locale={locale}
          onCollapsedChange={setRightCollapsed}
          definition={graph.definition}
          isDrawnOnCurrentDraft={graph.isCurrentDraft && run !== undefined}
          run={run}
          isLoading={runQuery.isLoading || runsQuery.isLoading}
          isError={runQuery.isError}
          error={runQuery.error}
          rows={rows}
          selectedStepId={selectedStepId}
          onSelectStep={selectStep}
          onUseAsTestInput={canTest && triggerKind === "webhook" ? useAsTestInput : undefined}
          canEditSteps={builder.canEditDefinition}
        />
      )}
    </div>
  );
};

/**
 * The middle of the Runs view: the shown run on its canvas, with the collapsed panels' pills over it,
 * a skeleton while it loads, or a note when there is no run yet.
 */
const RunsCanvasSection = ({
  isLoading,
  error,
  definition,
  run,
  rows,
  selectedStepId,
  onSelectStep,
  leftPill,
  onExpandRight,
  locale,
}: Readonly<{
  locale: string;
  isLoading: boolean;
  error: Error | null;
  definition: TWorkflowDefinition | null;
  run: TWorkflowRunDetail | undefined;
  rows: TRunDetailRow[] | null;
  selectedStepId: string | null;
  onSelectStep: (stepId: string | null) => void;
  leftPill: ReactNode;
  /** Set while the right panel is collapsed: its pill expands it. */
  onExpandRight: (() => void) | null;
}>) => {
  const { t } = useTranslation();
  if (isLoading) {
    return (
      <section className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
        <Skeleton className="m-4 h-[calc(100%-2rem)] rounded-lg" />
      </section>
    );
  }
  return (
    // Read-only: a flat, very light grey instead of the editor's dot grid on white.
    <section className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
      {definition ? (
        <WorkflowRunCanvas
          definition={definition}
          run={run ?? null}
          rows={rows}
          selectedStepId={selectedStepId}
          onSelectStep={onSelectStep}
        />
      ) : (
        <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-500">
          {error ? (
            <WorkflowAlert variant="error">
              {getWorkflowApiErrorMessage(error, t("workspace.workflows.load_failed"))}
            </WorkflowAlert>
          ) : (
            t("workspace.workflows.runs_none_yet")
          )}
        </div>
      )}
      {leftPill}
      {onExpandRight ? (
        <RunsStepPill
          locale={locale}
          definition={definition}
          run={run}
          rows={rows}
          selectedStepId={selectedStepId}
          onExpand={onExpandRight}
        />
      ) : null}
    </section>
  );
};
