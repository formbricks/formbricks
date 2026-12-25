"use client";

import { useCallback, useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TFilterProperty, TOpenFilters } from "@/modules/ui/components/table-toolbar/lib/types";
import { MAX_DASHBOARD_FILTERS, dashboardFilterTakesValues } from "../lib/dashboard-filters";
import { toOpenFilterProperty, toOpenToolbarFilter } from "../lib/dashboard-toolbar-filters";
import { toSavedFilters } from "../lib/stated-filters";
import type { useDashboardFiltersWrite } from "./use-dashboard-filters-write";
import type { useDashboardViewFilters } from "./use-dashboard-view-filters";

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
    const added = toSavedFilters(pinnable, openFilters, fieldLabel);
    if (openFilters.length + added.length > MAX_DASHBOARD_FILTERS) {
      toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
      return;
    }
    const isSaved = await save(
      { openFilters: [...openFilters, ...added] },
      t("workspace.analysis.dashboards.filters_pinned")
    );
    if (isSaved) handleFiltersChange(personalFilters.filter((filter) => !pinnable.includes(filter)));
  };

  const removeForEveryone = useCallback(
    (id: string) => {
      if (isSaving) return;
      const index = openFilters.findIndex((filter) => filter.id === id);
      const removed = openFilters[index];
      if (!removed) return;
      // Put back into the filters as they are by then, so a filter pinned meanwhile stays.
      const restore = (current: TAppDashboard) => ({
        openFilters: current.openFilters.some((filter) => filter.id === id)
          ? current.openFilters
          : current.openFilters.toSpliced(index, 0, removed),
      });
      void save(
        { openFilters: openFilters.filter((filter) => filter.id !== id) },
        t("workspace.analysis.dashboards.open_filter_removed"),
        {
          label: t("common.undo"),
          onClick: () => void save(restore, t("workspace.analysis.dashboards.open_filter_restored")),
        }
      );
    },
    [isSaving, openFilters, save, t]
  );

  const makeDefault = useCallback(
    async (id: string, values: string[]) => {
      // The person's own first: values that would not fit are refused before anyone gets them.
      if (!handleOpenPickChange(id, values)) return;
      const next = openFilters.map((filter) => (filter.id === id ? { ...filter, values } : filter));
      const isSaved = await save(
        { openFilters: next },
        t("workspace.analysis.dashboards.default_picks_saved")
      );
      // Saved, the values are the defaults this person follows; otherwise they stay their own.
      if (isSaved) forgetOpenPick(id, next);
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
      onChange: (id, values) => {
        handleOpenPickChange(id, values);
      },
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
