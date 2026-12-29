"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { AnalyticsResponse, TChartType } from "@/modules/ee/analysis/types/analysis";
import { useChartQuery } from "./use-chart-query";

export interface ChartQueryState {
  isLoading: boolean;
  error: string | null;
  isPending: boolean;
  /**
   * The form differs from the query the preview holds: an edit still waiting to run, running, or run
   * and rejected. A rejected edit never reaches the preview, so this is the only place it shows.
   */
  hasUnadoptedEdit: boolean;
}

export const IDLE_CHART_QUERY_STATE: ChartQueryState = {
  isLoading: false,
  error: null,
  isPending: false,
  hasUnadoptedEdit: false,
};

/** What a builder form takes from the dialog, whatever kind of chart it configures. */
export interface ChartBuilderFormProps {
  workspaceId: string;
  feedbackDirectoryId: string | null;
  chartType: TChartType;
  initialQuery?: TChartQuery;
  /**
   * The initial query arrives without rows (a preset), so run it once instead of treating it as
   * already executed the way a saved or AI-generated chart is.
   */
  runInitialQuery?: boolean;
  onChartGenerated?: (data: AnalyticsResponse) => void;
  onQueryStateChange?: (state: ChartQueryState) => void;
  /** Told of a complete query the preview does not hold yet, and of `undefined` once there is none. */
  onDraftChange?: (query: TChartQuery | undefined) => void;
}

interface UseChartAutoRunProps extends ChartBuilderFormProps {
  /** The query the form stands for right now. */
  currentQuery: TChartQuery;
  /** Whether it can run. An incomplete form is skipped silently; the preview keeps its last valid state. */
  isComplete: boolean;
  /** The display settings that change the answer, not only its look: a change to one re-runs the query. */
  config?: Pick<TChartConfig, "compareWith" | "minimumAnswers" | "showEmptyValues">;
  /** A stored query serialised as the form would run it, and as the form holds it once loaded. Stable. */
  toComparableJson: (query: TChartQuery | undefined, chartType: TChartType) => string;
  toAdoptedJson: (query: TChartQuery | undefined, chartType: TChartType) => string;
  /** Fills the form from a query handed in. */
  onInitialQuery: (query: TChartQuery) => void;
}

const AUTO_RUN_DEBOUNCE_MS = 500;

/**
 * Runs a builder form's query as it changes, half a second after the last edit, and reports how it stands to
 * the dialog. Returns `runNow`, for a change that is not in the query itself.
 */
export const useChartAutoRun = ({
  workspaceId,
  feedbackDirectoryId,
  chartType,
  initialQuery,
  runInitialQuery = false,
  onChartGenerated,
  onQueryStateChange,
  onDraftChange,
  currentQuery,
  isComplete,
  config,
  toComparableJson,
  toAdoptedJson,
  onInitialQuery,
}: Readonly<UseChartAutoRunProps>): { runNow: () => void } => {
  const { isLoading, error, runQuery } = useChartQuery(workspaceId, feedbackDirectoryId, initialQuery);
  const [isConfigDirty, setIsConfigDirty] = useState(false);
  const chartTypeRef = useRef(chartType);
  const onInitialQueryRef = useRef(onInitialQuery);
  useEffect(() => {
    chartTypeRef.current = chartType;
    onInitialQueryRef.current = onInitialQuery;
  }, [chartType, onInitialQuery]);

  // The query handed in is the one the preview shows; it is handed in again after every successful run.
  const [adoptedQueryJson, setAdoptedQueryJson] = useState(() => toAdoptedJson(initialQuery, chartType));

  const currentQueryJson = JSON.stringify(currentQuery);
  const configJson = JSON.stringify(config ?? {});
  const hasUnadoptedEdit = currentQueryJson !== adoptedQueryJson;

  useEffect(() => {
    onQueryStateChange?.({ isLoading, error, isPending: isConfigDirty || isLoading, hasUnadoptedEdit });
  }, [isLoading, error, isConfigDirty, hasUnadoptedEdit, onQueryStateChange]);

  // Its serialised form says when the query changed; the object is a new one on every render of some forms.
  const draftJson = hasUnadoptedEdit && isComplete ? currentQueryJson : null;
  useEffect(() => {
    onDraftChange?.(draftJson === null ? undefined : (JSON.parse(draftJson) as TChartQuery));
    return () => onDraftChange?.(undefined);
  }, [draftJson, onDraftChange]);

  // The dialog outlives the builder, so hand it back an idle state rather than this session's last one.
  const onQueryStateChangeRef = useRef(onQueryStateChange);
  useEffect(() => {
    onQueryStateChangeRef.current = onQueryStateChange;
  }, [onQueryStateChange]);
  useEffect(() => () => onQueryStateChangeRef.current?.(IDLE_CHART_QUERY_STATE), []);

  // The last query that was executed (or arrived pre-executed via initialQuery, e.g. from the
  // AI section or a saved chart). Auto-run only fires when the form drifts away from it.
  const lastRunQueryJsonRef = useRef<string | null>(
    initialQuery && !runInitialQuery ? toComparableJson(initialQuery, chartType) : null
  );
  const lastRunConfigRef = useRef(configJson);
  // Read by the effect below without re-running it; this effect is declared first, so it runs first.
  const runInitialQueryRef = useRef(runInitialQuery);
  useEffect(() => {
    runInitialQueryRef.current = runInitialQuery;
  }, [runInitialQuery]);

  const appliedInitialQueryRef = useRef<TChartQuery | null>(null);
  useEffect(() => {
    if (!initialQuery) return;
    if (appliedInitialQueryRef.current === initialQuery) return;
    appliedInitialQueryRef.current = initialQuery;
    lastRunQueryJsonRef.current = runInitialQueryRef.current
      ? null
      : toComparableJson(initialQuery, chartType);
    lastRunConfigRef.current = configJson;
    setAdoptedQueryJson(toAdoptedJson(initialQuery, chartType));
    onInitialQueryRef.current(initialQuery);
    // chartType only feeds the baseline above; a later switch is caught by the guard and left to
    // drift detection, which is what re-runs the query for the new type.
  }, [initialQuery, chartType, configJson, toComparableJson, toAdoptedJson]);

  // Latest-value ref so the debounce timer is not reset by parent re-renders or
  // identity changes of runQuery/onChartGenerated.
  const executeQueryRef = useRef<() => void>(() => {});
  const formQueryJsonRef = useRef(currentQueryJson);
  useEffect(() => {
    formQueryJsonRef.current = currentQueryJson;
    executeQueryRef.current = () => {
      lastRunQueryJsonRef.current = currentQueryJson;
      lastRunConfigRef.current = configJson;
      setIsConfigDirty(false);
      void runQuery(currentQuery, chartTypeRef.current, config).then((result) => {
        if (!result) return;
        // Edited while it ran: taking the result would put the form back to the query before the edit. The
        // edit runs next, and so does this query if the form returns to it.
        if (formQueryJsonRef.current !== currentQueryJson) {
          if (lastRunQueryJsonRef.current === currentQueryJson) lastRunQueryJsonRef.current = null;
          return;
        }
        onChartGenerated?.({ ...result, chartType: chartTypeRef.current });
      });
    };
  });

  useEffect(() => {
    const hasDrift =
      currentQueryJson !== lastRunQueryJsonRef.current || configJson !== lastRunConfigRef.current;
    setIsConfigDirty(hasDrift);

    if (!feedbackDirectoryId || !isComplete || !hasDrift) return undefined;

    const timeout = setTimeout(() => {
      executeQueryRef.current();
    }, AUTO_RUN_DEBOUNCE_MS);
    return () => clearTimeout(timeout);
  }, [currentQueryJson, configJson, isComplete, feedbackDirectoryId]);

  const runNow = useCallback(() => {
    if (feedbackDirectoryId && isComplete) executeQueryRef.current();
  }, [feedbackDirectoryId, isComplete]);

  return { runNow };
};
