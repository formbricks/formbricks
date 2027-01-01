"use client";

import { useCallback, useMemo } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type {
  TFilterProperty,
  TFilterScope,
  TLockedFilters,
  TOpenFilters,
  TOwnFilterScope,
} from "@/modules/ui/components/table-toolbar/lib/types";
import { type TDashboardFilterState, exceedsFiltersBudget } from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS } from "../lib/dashboard-filters";
import {
  fromToolbarFilters,
  toOpenFilterProperty,
  toOpenToolbarFilter,
  toStatedFilters,
  toToolbarFilters,
} from "../lib/dashboard-toolbar-filters";
import { toAppliedOpenFilters } from "../lib/open-filter-picks";
import {
  type TSharedScope,
  sharedFiltersOf,
  withFilterBack,
  withSharedFilter,
  withSharedValues,
  withoutSharedFilter,
} from "../lib/shared-filters";
import type { useDashboardFiltersWrite } from "./use-dashboard-filters-write";
import type { useDashboardViewFilters } from "./use-dashboard-view-filters";
import { useSharedFilterConfirm } from "./use-shared-filter-confirm";

/**
 * The filters a dashboard has for everyone (ADR-0026): the locked ones, applied by the server to every read,
 * and the Open ones, pinned with defaults that each person changes for themselves. An editor sets who sees
 * a filter one at a time, from its popover: only them, pinned, or locked. Every change that reaches other
 * people asks first (`useSharedFilterConfirm`); everyone else gets the chips without those handlers.
 */
export const useSharedDashboardFilters = ({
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
    | "handleOpenPickChange"
    | "forgetOpenPick"
    | "addPersonalFilter"
    | "dropPersonalFilter"
  >;
  properties: readonly TFilterProperty[];
  fieldLabel: (field: string) => string;
  canEdit: boolean;
  write: ReturnType<typeof useDashboardFiltersWrite>;
}>) => {
  const { t } = useTranslation();
  const { save } = write;
  const { confirm, ...confirmation } = useSharedFilterConfirm();
  const {
    personalFilters,
    pickedOpenFilters,
    handleOpenPickChange,
    forgetOpenPick,
    addPersonalFilter,
    dropPersonalFilter,
  } = viewFilters;

  const hasRoom = useCallback(
    (scope: TSharedScope): boolean => {
      if (sharedFiltersOf(dashboard, scope).length < MAX_DASHBOARD_FILTERS) return true;
      toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
      return false;
    },
    [dashboard, t]
  );

  const sharedToast = useCallback(
    (scope: TSharedScope) =>
      scope === "open"
        ? t("workspace.analysis.dashboards.filter_pinned")
        : t("workspace.analysis.dashboards.filter_locked"),
    [t]
  );

  /** Give everyone one of the person's own filters, which then leaves their own. */
  const shareOwnFilter = useCallback(
    (filter: TDashboardFilterState, scope: TSharedScope) => {
      if (!hasRoom(scope)) return;
      confirm(scope === "open" ? "pin" : "lock", async () => {
        const saved = await save(
          (current) => withSharedFilter(current, scope, filter, fieldLabel(filter.field)),
          sharedToast(scope)
        );
        if (saved) dropPersonalFilter(filter);
      });
    },
    [confirm, dropPersonalFilter, fieldLabel, hasRoom, save, sharedToast]
  );

  /** Move a filter everyone has to the other shared list, or make it the editor's own again. */
  const moveSharedFilter = useCallback(
    (from: TSharedScope, id: string, values: string[], to: TFilterScope) => {
      const source = sharedFiltersOf(dashboard, from).find((filter) => filter.id === id);
      if (!source || to === from) return;
      const filter = { field: source.field, operator: source.operator, values };
      if (to !== "own") {
        if (!hasRoom(to)) return;
        confirm(to === "open" ? "pin" : "lock", () => {
          void save(
            (current) => withSharedFilter(withoutSharedFilter(current, from, id), to, filter, source.label),
            sharedToast(to)
          );
        });
        return;
      }
      // What the editor's view holds beside it, which it has to fit with.
      const others = [
        ...toAppliedOpenFilters(pickedOpenFilters.filter((picked) => picked.filter.id !== id)),
        ...personalFilters,
      ];
      if (others.length >= MAX_DASHBOARD_FILTERS) {
        toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
        return;
      }
      if (exceedsFiltersBudget([...others, filter])) {
        toast.error(t("workspace.analysis.dashboards.filter_picks_too_long"));
        return;
      }
      confirm("unshare", async () => {
        const saved = await save(
          (current) => withoutSharedFilter(current, from, id),
          t("workspace.analysis.dashboards.filter_unshared")
        );
        if (saved) addPersonalFilter(filter, saved.openFilters);
      });
    },
    [addPersonalFilter, confirm, dashboard, hasRoom, pickedOpenFilters, personalFilters, save, sharedToast, t]
  );

  const removeForEveryone = useCallback(
    (scope: TSharedScope, id: string) => {
      const list = sharedFiltersOf(dashboard, scope);
      const index = list.findIndex((filter) => filter.id === id);
      const removed = list[index];
      if (!removed) return;
      const putBack = () =>
        void save(
          (current) => withFilterBack(current, scope, removed, index),
          t("workspace.analysis.dashboards.shared_filter_restored")
        );
      confirm("remove", () => {
        void save(
          (current) => withoutSharedFilter(current, scope, id),
          t("workspace.analysis.dashboards.shared_filter_removed"),
          { label: t("common.undo"), onClick: putBack }
        );
      });
    },
    [confirm, dashboard, save, t]
  );

  const changeLockedValues = useCallback(
    (id: string, values: string[]) =>
      confirm("change", () => {
        void save(
          (current) => withSharedValues(current, "locked", id, values),
          t("workspace.analysis.dashboards.filter_changed")
        );
      }),
    [confirm, save, t]
  );

  const setAsDefault = useCallback(
    (id: string, values: string[]) => {
      // The person's own first: values that would not fit are refused before anyone gets them.
      if (!handleOpenPickChange(id, values)) return;
      confirm("setDefault", async () => {
        const saved = await save(
          (current) => withSharedValues(current, "open", id, values),
          t("workspace.analysis.dashboards.default_picks_saved")
        );
        // Saved, the values are the defaults this person follows; otherwise they stay their own.
        if (saved) forgetOpenPick(id, saved.openFilters);
      });
    },
    [confirm, forgetOpenPick, handleOpenPickChange, save, t]
  );

  const openFilters = useMemo(
    (): TOpenFilters => ({
      filters: pickedOpenFilters.map(({ filter, values }) => ({
        id: filter.id,
        property: toOpenFilterProperty(filter, properties),
        filter: toOpenToolbarFilter(filter, values),
        defaultValues: filter.values,
      })),
      hint: canEdit
        ? t("workspace.analysis.dashboards.open_filter_hint_editor")
        : t("workspace.analysis.dashboards.open_filter_hint"),
      onChange: (id, values) => {
        handleOpenPickChange(id, values);
      },
      ...(canEdit
        ? {
            onRemove: (id: string) => removeForEveryone("open", id),
            onMakeDefault: setAsDefault,
            onChangeScope: (id: string, values: string[], to: TFilterScope) =>
              moveSharedFilter("open", id, values, to),
          }
        : {}),
    }),
    [
      canEdit,
      handleOpenPickChange,
      moveSharedFilter,
      pickedOpenFilters,
      properties,
      removeForEveryone,
      setAsDefault,
      t,
    ]
  );

  const locked = useMemo((): TLockedFilters => {
    // The toolbar shows only the locked filters it can name; each keeps its place in the saved list.
    const shown = dashboard.filters.flatMap((filter) =>
      toToolbarFilters(toStatedFilters([filter])).map((toolbarFilter) => ({ toolbarFilter, filter }))
    );
    const idAt = (index: number): string => shown[index]?.filter.id ?? "";
    return {
      filters: shown.map(({ toolbarFilter }) => toolbarFilter),
      labels: shown.map(({ filter }) => filter.label ?? ""),
      hint: canEdit
        ? t("workspace.analysis.dashboards.locked_filter_hint_editor")
        : t("workspace.analysis.dashboards.locked_filter_hint"),
      valueHint: t("workspace.analysis.dashboards.locked_value_hint"),
      ...(canEdit
        ? {
            onRemove: (index: number) => removeForEveryone("locked", idAt(index)),
            onChange: (index: number, values: string[]) => changeLockedValues(idAt(index), values),
            onChangeScope: (index: number, values: string[], to: TFilterScope) =>
              moveSharedFilter("locked", idAt(index), values, to),
          }
        : {}),
    };
  }, [canEdit, changeLockedValues, dashboard.filters, moveSharedFilter, removeForEveryone, t]);

  const scope = useMemo(
    (): TOwnFilterScope | undefined =>
      canEdit
        ? {
            onChangeScope: (toolbarFilter, to) => {
              const [filter] = fromToolbarFilters([toolbarFilter]);
              if (filter && to !== "own") shareOwnFilter(filter, to);
            },
          }
        : undefined,
    [canEdit, shareOwnFilter]
  );

  return { locked, openFilters, scope, confirmation };
};
