import type { TV3DashboardResource } from "@/app/api/v3/dashboards/lib/resources";
import type { TXlsxCell } from "@/lib/analysis-export/xlsx-writer";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import type { TDashboardDateFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import {
  toOpenFilterProperty,
  toOpenToolbarFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-toolbar-filters";
import { getChipParts, getOpenChipParts } from "@/modules/ui/components/table-toolbar/lib/chip-label";
import type { TFilterProperty } from "@/modules/ui/components/table-toolbar/lib/types";
import { dateRangeText } from "./date-range-text";
import type { TExportContext, TExportSheet } from "./types";

type TDashboardFilterValues = TV3DashboardResource["filters"][number];

export type TExportedFilters = {
  /** What the person's dashboard is read with: `null` leaves each chart its own dates. */
  dateFilter: TDashboardDateFilter | null;
  /** Locked for everyone by an editor. */
  locked: readonly TDashboardFilterValues[];
  /** Pinned for everyone, whose values are the person's. */
  open: readonly TDashboardFilterValues[];
  /** The filters the request named, the picks of the Open filters among them. */
  requested: readonly TDashboardFilterValues[];
  /** The person's data access (ADR-0061), as the dashboard shows it to them. */
  access: NonNullable<TV3DashboardResource["viewerAccess"]>["chips"];
};

const dateText = (filter: TDashboardDateFilter | null, context: TExportContext): string => {
  if (!filter) return context.t("workspace.analysis.dashboards.date_filter_default");
  if (filter.type === "all-time") return dateRangeText(null, context);
  return dateRangeText(filter.type === "preset" ? filter.value : filter.range, context);
};

/**
 * Each Open filter with the values the request gives it, none being All, and the filters left over, which
 * are the person's own. A request does not say which is which: an Open filter's is the first on the same
 * field with the same operator.
 */
const splitRequested = ({ open, requested }: Pick<TExportedFilters, "open" | "requested">) => {
  const own = [...requested];
  const pinned = open.map((filter) => {
    const index = own.findIndex(
      ({ field, operator }) => field === filter.field && operator === filter.operator
    );
    const [picked] = index === -1 ? [] : own.splice(index, 1);
    return { ...filter, values: picked?.values ?? [], defaultValues: filter.values };
  });
  return { pinned, own };
};

/** The first sheet: whose view of which dashboard this is, and every filter the numbers were read with. */
export const buildFilterSheet = (
  {
    dashboardName,
    viewedAs,
    filters,
    properties,
  }: {
    dashboardName: string;
    /** The Member an editor looked at the dashboard as. */
    viewedAs?: string;
    filters: TExportedFilters;
    /** The filter bar's properties, which name the fields and their values. */
    properties: readonly TFilterProperty[];
  },
  context: TExportContext
): TExportSheet => {
  const { t, locale, timeZone, now } = context;
  const { pinned, own } = splitRequested(filters);

  // Only an Open filter without a value reads "All"; "is set" has none and still narrows.
  const toRow = (
    filter: TDashboardFilterValues,
    setBy: string,
    getParts: typeof getChipParts = getChipParts
  ): TXlsxCell[] => {
    const { label, value } = getParts(
      toOpenToolbarFilter(filter, filter.values),
      toOpenFilterProperty(filter, properties),
      t,
      locale
    );
    return [label, value || null, setBy];
  };

  // A file read without a pick for an Open filter has other numbers than the app opens on: it says so.
  const toPinnedRow = (filter: (typeof pinned)[number]): TXlsxCell[] => {
    const row = toRow(filter, t("workspace.analysis.dashboards.export_set_by_pinned"), getOpenChipParts);
    if (filter.values.length > 0 || filter.defaultValues.length === 0) return row;
    const { value } = getOpenChipParts(
      toOpenToolbarFilter(filter, filter.defaultValues),
      toOpenFilterProperty(filter, properties),
      t,
      locale
    );
    const [label, , setBy] = row;
    return [label, t("workspace.analysis.dashboards.export_all_but_default", { value }), setBy];
  };

  return {
    name: t("workspace.analysis.dashboards.export_filters"),
    intro: [
      dashboardName,
      t("workspace.analysis.dashboards.export_downloaded_on", {
        date: formatDateTimeForDisplay(now, locale, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone,
        }),
        timeZone,
      }),
      ...(viewedAs ? [t("workspace.analysis.dashboards.export_viewed_as", { member: viewedAs })] : []),
    ],
    header: [
      t("common.filter"),
      t("common.table_toolbar.value"),
      t("workspace.analysis.dashboards.export_set_by"),
    ],
    rows: [
      [
        t("workspace.analysis.charts.date_range"),
        dateText(filters.dateFilter, context),
        filters.dateFilter ? t("workspace.analysis.dashboards.export_set_by_you") : null,
      ],
      ...filters.access.map(({ label, values }) => [
        label,
        values.join(", ") || "—",
        t("workspace.analysis.dashboards.export_set_by_access"),
      ]),
      ...filters.locked.map((filter) =>
        toRow(filter, t("workspace.analysis.dashboards.export_set_by_locked"))
      ),
      ...pinned.map(toPinnedRow),
      ...own.map((filter) => toRow(filter, t("workspace.analysis.dashboards.export_set_by_you"))),
    ],
  };
};
