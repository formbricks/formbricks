"use client";

import { useCallback, useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TLockedFilters } from "@/modules/ui/components/table-toolbar";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS } from "../lib/dashboard-filters";
import { toStatedFilters, toToolbarFilters } from "../lib/dashboard-toolbar-filters";
import { toSavedFilters } from "../lib/stated-filters";
import type { useDashboardFiltersWrite } from "./use-dashboard-filters-write";

/** The filters that were unlocked, beside the ones the dashboard has by then: a filter locked meanwhile stays. */
const withFiltersBack = (
  unlocked: TAppDashboard["filters"],
  current: TAppDashboard["filters"]
): TAppDashboard["filters"] => {
  const kept = new Set(current.map(({ id }) => id));
  return [...unlocked.filter(({ id }) => !kept.has(id)), ...current];
};

/**
 * The filters an editor locks on a dashboard (ADR-0026): saved on it with their values, applied by the
 * server to every read whoever reads it, and shown locked before each person's own. An editor locks the
 * filters they have set, which then leave their own; a locked one comes off only by an editor's unlock, one
 * at a time from its chip or all at once.
 */
export const useLockedDashboardFilters = ({
  dashboard,
  personalFilters,
  fieldLabel,
  onPersonalFiltersChange,
  canEdit,
  write,
}: Readonly<{
  dashboard: TAppDashboard;
  personalFilters: readonly TDashboardFilterState[];
  fieldLabel: (field: string) => string;
  onPersonalFiltersChange: (filters: TDashboardFilterState[]) => void;
  canEdit: boolean;
  write: ReturnType<typeof useDashboardFiltersWrite>;
}>) => {
  const { t } = useTranslation();
  const { save, isSaving } = write;

  /** Lock the person's own filters for everyone: they join the locked ones and leave the person's own. */
  const lockPersonalFilters = useCallback(async () => {
    const added = toSavedFilters(personalFilters, toStatedFilters(dashboard.filters), fieldLabel);
    if (dashboard.filters.length + added.length > MAX_DASHBOARD_FILTERS) {
      toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
      return;
    }
    const next = [...dashboard.filters, ...added];
    if (await save({ filters: next }, t("workspace.analysis.dashboards.filters_locked")))
      onPersonalFiltersChange([]);
  }, [dashboard.filters, fieldLabel, onPersonalFiltersChange, personalFilters, save, t]);

  /**
   * Unlock every locked filter at once, with an undo in the toast that locks them again — as removing a
   * chart from the dashboard does.
   */
  const unlockAllFilters = useCallback(async () => {
    const previous = dashboard.filters;
    await save({ filters: [] }, t("workspace.analysis.dashboards.filters_unlocked"), {
      label: t("common.undo"),
      onClick: () =>
        void save(
          (current) => ({ filters: withFiltersBack(previous, current.filters) }),
          t("workspace.analysis.dashboards.filters_locked")
        ),
    });
  }, [dashboard.filters, save, t]);

  // The toolbar shows only the locked filters it can name; each keeps its place in the saved list.
  const shown = useMemo(
    () =>
      dashboard.filters.flatMap((filter, index) =>
        toToolbarFilters(toStatedFilters([filter])).map((toolbarFilter) => ({ toolbarFilter, index }))
      ),
    [dashboard.filters]
  );

  const locked: TLockedFilters = {
    filters: shown.map(({ toolbarFilter }) => toolbarFilter),
    labels: shown.map(({ index }) => dashboard.filters[index]?.label ?? ""),
    hint: canEdit
      ? t("workspace.analysis.dashboards.locked_filter_hint_editor")
      : t("workspace.analysis.dashboards.locked_filter_hint"),
    valueHint: t("workspace.analysis.dashboards.locked_value_hint"),
    onRemove: canEdit
      ? (shownIndex) => {
          const source = shown[shownIndex];
          if (!source || isSaving) return;
          void save(
            { filters: dashboard.filters.filter((_, index) => index !== source.index) },
            t("workspace.analysis.dashboards.filter_unlocked")
          );
        }
      : undefined,
  };

  return {
    locked,
    canLock: canEdit && personalFilters.length > 0,
    lockPersonalFilters,
    // Locking wins the one place both would take: an editor with filters of their own locks them first.
    canUnlockAll: canEdit && personalFilters.length === 0 && dashboard.filters.length > 0,
    unlockAllFilters,
    isSaving,
  };
};
