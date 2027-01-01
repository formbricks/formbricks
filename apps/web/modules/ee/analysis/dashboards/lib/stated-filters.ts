import { createId } from "@paralleldrive/cuid2";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import { MAX_DASHBOARD_FILTER_LABEL_LENGTH, type TStatedDashboardFilter } from "./dashboard-filters";

/** Whether two filters state the same: field, operator and values, in order. */
export const isSameStatedFilter = (a: TDashboardFilterState, b: TDashboardFilterState): boolean =>
  a.field === b.field && a.operator === b.operator && a.values.join("\u0000") === b.values.join("\u0000");

/**
 * A person's own filters as an editor saves them on the dashboard, locked or open: named, with a new id
 * each, leaving out one `saved` already states and one stated twice.
 */
export const toSavedFilters = (
  personal: readonly TDashboardFilterState[],
  saved: readonly TDashboardFilterState[],
  fieldLabel: (field: string) => string
): TStatedDashboardFilter[] =>
  personal
    .filter(
      (filter, index) =>
        !saved.some((current) => isSameStatedFilter(current, filter)) &&
        personal.findIndex((other) => isSameStatedFilter(other, filter)) === index
    )
    .map(({ field, operator, values }) => ({
      id: createId(),
      field,
      operator,
      label: fieldLabel(field).slice(0, MAX_DASHBOARD_FILTER_LABEL_LENGTH),
      values: [...values],
    }));
