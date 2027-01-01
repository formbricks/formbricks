import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import type { TFilterScope } from "@/modules/ui/components/table-toolbar/lib/types";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import type { TStatedDashboardFilter } from "./dashboard-filters";
import { toSavedFilters } from "./stated-filters";

/** The filters a dashboard has for everyone (ADR-0026): the locked ones, and the Open ones pinned on it. */
export type TSharedFilters = Pick<TAppDashboard, "filters" | "openFilters">;

/** The scopes a filter is saved on the dashboard in. */
export type TSharedScope = Exclude<TFilterScope, "own">;

const LIST_OF = { locked: "filters", open: "openFilters" } as const;

export const sharedFiltersOf = (
  dashboard: TSharedFilters,
  scope: TSharedScope
): readonly TStatedDashboardFilter[] => dashboard[LIST_OF[scope]];

const withList = (
  { filters, openFilters }: TSharedFilters,
  scope: TSharedScope,
  list: TStatedDashboardFilter[]
): TSharedFilters => ({ filters, openFilters, [LIST_OF[scope]]: list });

/** The dashboard's filters with one more for everyone, unless it already states the same one. */
export const withSharedFilter = (
  dashboard: TSharedFilters,
  scope: TSharedScope,
  filter: TDashboardFilterState,
  label: string
): TSharedFilters => {
  const list = sharedFiltersOf(dashboard, scope);
  return withList(dashboard, scope, [...list, ...toSavedFilters([filter], list, () => label)]);
};

export const withoutSharedFilter = (
  dashboard: TSharedFilters,
  scope: TSharedScope,
  id: string
): TSharedFilters =>
  withList(
    dashboard,
    scope,
    sharedFiltersOf(dashboard, scope).filter((filter) => filter.id !== id)
  );

export const withSharedValues = (
  dashboard: TSharedFilters,
  scope: TSharedScope,
  id: string,
  values: readonly string[]
): TSharedFilters =>
  withList(
    dashboard,
    scope,
    sharedFiltersOf(dashboard, scope).map((filter) =>
      filter.id === id ? { ...filter, values: [...values] } : filter
    )
  );

/** A filter that was taken off, back in its place among the ones the dashboard has by then. */
export const withFilterBack = (
  dashboard: TSharedFilters,
  scope: TSharedScope,
  filter: TStatedDashboardFilter,
  index: number
): TSharedFilters => {
  const list = sharedFiltersOf(dashboard, scope);
  return list.some(({ id }) => id === filter.id)
    ? withList(dashboard, scope, [...list])
    : withList(dashboard, scope, list.toSpliced(index, 0, filter));
};
