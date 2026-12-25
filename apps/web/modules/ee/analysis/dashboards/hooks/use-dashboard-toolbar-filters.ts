"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TChartDateRangeInput } from "@/modules/ee/analysis/lib/api-client";
import type { TFilterProperty, TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import type { TDashboardFilterOperator, TOpenDashboardFilter } from "../lib/dashboard-filters";
import {
  buildToolbarProperties,
  fromToolbarFilters,
  pinnedOnlyFields,
  toToolbarFilters,
} from "../lib/dashboard-toolbar-filters";
import { useDashboardViewAs } from "./dashboard-view-as";
import { useDashboardEmbeddedFields } from "./use-dashboard-embedded-fields";

/** The operators that compare an embedded-data key as a number. */
const NUMBER_OPERATORS: readonly TDashboardFilterOperator[] = ["gt", "gte", "lt", "lte"];

const namesWith = (
  fields: ReturnType<typeof pinnedOnlyFields>,
  operators: readonly TDashboardFilterOperator[]
): string[] => fields.filter(({ operator }) => operators.includes(operator)).map(({ name }) => name);

/**
 * A dashboard's filters for the table toolbar: its properties (the charts' datasets' dimensions and
 * embedded-data keys), the filters as the toolbar holds them, and how a change reaches the dashboard.
 */
export const useDashboardToolbarFilters = ({
  dashboardId,
  datasetIds,
  filters,
  personalFilters,
  openFilters,
  dateRange,
  onFiltersChange,
}: Readonly<{
  dashboardId: string;
  datasetIds: readonly string[];
  /** Every filter the charts are read with, which the value lists are narrowed by too. */
  filters: readonly TDashboardFilterState[];
  personalFilters: readonly TDashboardFilterState[];
  openFilters: readonly TOpenDashboardFilter[];
  dateRange: TChartDateRangeInput | null;
  onFiltersChange: (filters: TDashboardFilterState[]) => void;
}>) => {
  const { t } = useTranslation();
  const viewAs = useDashboardViewAs();
  const fields = useDashboardEmbeddedFields({ dashboardId, datasetIds });
  const pinnedOnly = useMemo(
    () => pinnedOnlyFields(openFilters, fields.embeddedFields),
    [openFilters, fields.embeddedFields]
  );
  const allProperties = useMemo(
    () =>
      buildToolbarProperties({
        t,
        embeddedFields: [...fields.embeddedFields, ...pinnedOnly],
        topicFields: fields.topicFields,
        numericFields: new Set([...fields.numericFields, ...namesWith(pinnedOnly, NUMBER_OPERATORS)]),
        notEqualsFields: new Set(namesWith(pinnedOnly, ["notEquals"])),
        dashboardId,
        viewAs,
        filters,
        dateRange,
      }),
    [
      t,
      fields.embeddedFields,
      pinnedOnly,
      fields.topicFields,
      fields.numericFields,
      dashboardId,
      viewAs,
      filters,
      dateRange,
    ]
  );
  // What this person can add a filter on themselves: a key only an Open filter offers takes no other.
  const properties = useMemo(() => {
    const names = new Set(pinnedOnly.map(({ name }) => name));
    return allProperties.filter((property) => !names.has(property.id));
  }, [allProperties, pinnedOnly]);
  const toolbarFilters = useMemo(() => toToolbarFilters(personalFilters), [personalFilters]);
  const labelOf = useMemo(() => {
    const labels = new Map<string, string>(
      allProperties.map((property: TFilterProperty) => [property.id, property.label])
    );
    return (field: string) => labels.get(field) ?? field;
  }, [allProperties]);

  return {
    properties,
    allProperties,
    filters: toolbarFilters,
    setFilters: (next: TTableFilter[]) => onFiltersChange(fromToolbarFilters(next)),
    fieldLabel: labelOf,
  };
};
