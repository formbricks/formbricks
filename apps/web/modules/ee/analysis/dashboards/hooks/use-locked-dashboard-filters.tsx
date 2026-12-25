"use client";

import { createId } from "@paralleldrive/cuid2";
import { useCallback, useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TLockedFilters } from "@/modules/ui/components/table-toolbar";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import {
  MAX_DASHBOARD_FILTERS,
  MAX_DASHBOARD_FILTER_LABEL_LENGTH,
  type TLockedDashboardFilter,
} from "../lib/dashboard-filters";
import { toStatedFilters, toToolbarFilters } from "../lib/dashboard-toolbar-filters";
import type { useDashboardFiltersWrite } from "./use-dashboard-filters-write";

export const isSameStatedFilter = (a: TDashboardFilterState, b: TDashboardFilterState): boolean =>
  a.field === b.field && a.operator === b.operator && a.values.join("\u0000") === b.values.join("\u0000");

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
    const locked = toStatedFilters(dashboard.filters);
    const added = personalFilters.filter(
      (filter, index) =>
        !locked.some((current) => isSameStatedFilter(current, filter)) &&
        personalFilters.findIndex((other) => isSameStatedFilter(other, filter)) === index
    );
    if (dashboard.filters.length + added.length > MAX_DASHBOARD_FILTERS) {
      toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
      return;
    }
    const next: TLockedDashboardFilter[] = [
      ...dashboard.filters,
      ...added.map((filter) => ({
        id: createId(),
        field: filter.field,
        operator: filter.operator,
        label: fieldLabel(filter.field).slice(0, MAX_DASHBOARD_FILTER_LABEL_LENGTH),
        values: [...filter.values],
      })),
    ];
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
      onClick: () => void save({ filters: previous }, t("workspace.analysis.dashboards.filters_locked")),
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
