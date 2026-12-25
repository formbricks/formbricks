import "server-only";
import type { TDashboardsAccessContext } from "@/app/api/v3/lib/dashboards-access";
import { problemForbidden } from "@/app/api/v3/lib/response";
import {
  type TDashboardFilter,
  parseStoredOpenFilters,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import type { TDashboardChartsRow } from "./service";

/**
 * A Dashboard viewer sees a dashboard's data only as its charts show it (ADR-0025). An embedded-data key
 * can hold anything — an email, a free-text note — so a viewer may filter by, and list the values of, only
 * the keys some chart on the dashboard groups by, or a Response table shows as a column: values the charts already show them. The exception is a
 * key an editor pinned as an Open filter: pinning is the editor's decision to offer it, with that filter's
 * operator only (ENG-8563). Every other key is left out of their field list and refused when named. Locked
 * filters are not affected: an editor chose them, and they apply to every read whatever the key.
 */

/** The embedded-data fields some chart on the dashboard groups by, or shows as a Response table column. */
export const getGroupedEmbeddedFields = (widgets: TDashboardChartsRow["widgets"]): ReadonlySet<string> => {
  const fields = new Set<string>();
  for (const { chart } of widgets) {
    const { dimensions } = (chart.query ?? {}) as { dimensions?: unknown };
    let shown: unknown[] = Array.isArray(dimensions) ? dimensions : [];
    if (isResponseTableQuery(chart.query)) {
      shown = chart.query.columns.map((column) => (column.type === "field" ? column.field : undefined));
    }
    for (const field of shown) {
      if (typeof field === "string" && isEmbeddedMemberName(field)) fields.add(field);
    }
  }
  return fields;
};

/** Whether the caller may filter by `field` on this dashboard: anyone but a viewer, any field but an ungrouped key. */
export const mayFilterBy = (
  access: TDashboardsAccessContext,
  field: string,
  grouped: ReadonlySet<string>
): boolean => !access.asDashboardViewer || !isEmbeddedMemberName(field) || grouped.has(field);

/** Whether an editor pinned this field with this operator as an Open filter of the dashboard. */
const isPinned = (
  { field, operator }: Pick<TDashboardFilter, "field" | "operator">,
  openFilters: unknown
): boolean =>
  parseStoredOpenFilters(openFilters).some((open) => open.field === field && open.operator === operator);

/**
 * The 403 for a Dashboard viewer whose filter names an embedded-data key no chart on the dashboard groups by
 * and no Open filter pins with that operator, or `null` when every filter is one they may use.
 */
export const refuseUngroupedFieldsForViewer = (
  access: TDashboardsAccessContext,
  filters: readonly Pick<TDashboardFilter, "field" | "operator">[],
  { widgets, openFilters }: Pick<TDashboardChartsRow, "widgets" | "openFilters">,
  { requestId, instance }: { requestId: string; instance?: string }
): Response | null => {
  if (!access.asDashboardViewer || !filters.some(({ field }) => isEmbeddedMemberName(field))) return null;
  const grouped = getGroupedEmbeddedFields(widgets);
  return filters.every(
    (filter) => mayFilterBy(access, filter.field, grouped) || isPinned(filter, openFilters)
  )
    ? null
    : problemForbidden(
        requestId,
        "A Dashboard viewer can filter only by embedded data the dashboard's charts group by, or that an Open filter pins, with its operator.",
        instance
      );
};
