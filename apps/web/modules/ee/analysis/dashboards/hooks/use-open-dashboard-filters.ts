"use client";

import { createId } from "@paralleldrive/cuid2";
import { useCallback, useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TFilterProperty, TOpenFilters } from "@/modules/ui/components/table-toolbar/lib/types";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import {
  MAX_DASHBOARD_FILTERS,
  MAX_DASHBOARD_FILTER_LABEL_LENGTH,
  type TOpenDashboardFilter,
  dashboardFilterTakesValues,
} from "../lib/dashboard-filters";
import { toOpenFilterProperty, toOpenToolbarFilter } from "../lib/dashboard-toolbar-filters";
import type { useDashboardFiltersWrite } from "./use-dashboard-filters-write";
import type { useDashboardViewFilters } from "./use-dashboard-view-filters";
import { isSameStatedFilter } from "./use-locked-dashboard-filters";

/**
 * A dashboard's Open filters (ADR-0026): pinned on it by an editor with default values, and set by each
 * person for themselves (`useDashboardViewFilters`). An editor pins the filters they have set, whose
 * values become the defaults, and takes one off, or changes its defaults, for everyone.
 */
export const useOpenDashboardFilters = ({
  dashboard,
  viewFilters,
  properties,
  fieldLabel,
  canEdit,
  write,
}: Readonly<{
  dashboard: TAppDashboard;
  viewFilters: Pick<
    ReturnType<typeof useDashboardViewFilters>,
    | "personalFilters"
    | "pickedOpenFilters"
    | "handleFiltersChange"
    | "handleOpenPickChange"
    | "forgetOpenPick"
  >;
  properties: readonly TFilterProperty[];
  fieldLabel: (field: string) => string;
  canEdit: boolean;
  write: ReturnType<typeof useDashboardFiltersWrite>;
}>) => {
  const { t } = useTranslation();
  const { save, isSaving } = write;
  const { personalFilters, pickedOpenFilters, handleFiltersChange, handleOpenPickChange, forgetOpenPick } =
    viewFilters;
  const { openFilters } = dashboard;

  // "Is set" and "is not set" have no value to pick, so they stay the person's own, to be locked.
  const pinnable = personalFilters.filter(({ operator }) => dashboardFilterTakesValues(operator));

  /** Pin the person's own filters for everyone: their values become the defaults, and they leave their own. */
  const pinPersonalFilters = async () => {
    const isPinned = (filter: TDashboardFilterState) =>
      openFilters.some((current) => isSameStatedFilter(current, filter));
    const added = pinnable.filter(
      (filter, index) =>
        !isPinned(filter) && pinnable.findIndex((other) => isSameStatedFilter(other, filter)) === index
    );
    if (openFilters.length + added.length > MAX_DASHBOARD_FILTERS) {
      toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
      return;
    }
    const next: TOpenDashboardFilter[] = [
      ...openFilters,
      ...added.map(({ field, operator, values }) => ({
        id: createId(),
        field,
        operator,
        label: fieldLabel(field).slice(0, MAX_DASHBOARD_FILTER_LABEL_LENGTH),
        values: [...values],
      })),
    ];
    const isSaved = await save({ openFilters: next }, t("workspace.analysis.dashboards.filters_pinned"));
    if (isSaved) handleFiltersChange(personalFilters.filter((filter) => !pinnable.includes(filter)));
  };

  const removeForEveryone = useCallback(
    (id: string) => {
      if (isSaving) return;
      void save(
        { openFilters: openFilters.filter((filter) => filter.id !== id) },
        t("workspace.analysis.dashboards.open_filter_removed"),
        {
          label: t("common.undo"),
          onClick: () => void save({ openFilters }, t("workspace.analysis.dashboards.open_filter_restored")),
        }
      );
    },
    [isSaving, openFilters, save, t]
  );

  const makeDefault = useCallback(
    async (id: string, values: string[]) => {
      const isSaved = await save(
        { openFilters: openFilters.map((filter) => (filter.id === id ? { ...filter, values } : filter)) },
        t("workspace.analysis.dashboards.default_picks_saved")
      );
      // Saved, the values are the defaults this person follows; otherwise they stay their own.
      if (isSaved) forgetOpenPick(id);
      else handleOpenPickChange(id, values);
    },
    [forgetOpenPick, handleOpenPickChange, openFilters, save, t]
  );

  const toolbarFilters = useMemo(
    (): TOpenFilters => ({
      filters: pickedOpenFilters.map(({ filter, values }) => ({
        id: filter.id,
        property: toOpenFilterProperty(filter, properties),
        filter: toOpenToolbarFilter(filter, values),
        defaultValues: filter.values,
      })),
      hint: t("workspace.analysis.dashboards.open_filter_hint"),
      onChange: handleOpenPickChange,
      onRemove: canEdit ? removeForEveryone : undefined,
      onMakeDefault: canEdit ? (id, values) => void makeDefault(id, values) : undefined,
    }),
    [canEdit, handleOpenPickChange, makeDefault, pickedOpenFilters, properties, removeForEveryone, t]
  );

  return {
    toolbarFilters,
    /** Whether the editor has filters of their own; those that can only be locked leave nothing to pin. */
    canPin: canEdit && personalFilters.length > 0,
    hasPinnable: pinnable.length > 0,
    pinPersonalFilters,
    isSaving,
  };
};
