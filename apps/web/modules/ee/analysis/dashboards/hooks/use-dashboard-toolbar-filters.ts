"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TChartDateRangeInput } from "@/modules/ee/analysis/lib/api-client";
import { getChipLabel } from "@/modules/ui/components/table-toolbar/lib/chip-label";
import type { TFilterProperty, TTableFilter } from "@/modules/ui/components/table-toolbar/lib/types";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import type { TOpenDashboardFilter } from "../lib/dashboard-filters";
import {
  buildToolbarProperties,
  fromToolbarFilters,
  pinnedOnlyFields,
  toToolbarFilters,
  withPinnedFields,
} from "../lib/dashboard-toolbar-filters";
import { useDashboardViewAs } from "./dashboard-view-as";
import { useDashboardEmbeddedFields } from "./use-dashboard-embedded-fields";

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
  const { embeddedFields, topicFields, numericFields } = useDashboardEmbeddedFields({
    dashboardId,
    datasetIds,
  });
  const pinnedOnly = useMemo(
    () => pinnedOnlyFields(openFilters, embeddedFields),
    [openFilters, embeddedFields]
  );
  const allProperties = useMemo(
    () =>
      buildToolbarProperties({
        t,
        ...withPinnedFields({ embeddedFields, topicFields, numericFields }, pinnedOnly),
        dashboardId,
        viewAs,
        filters,
        dateRange,
      }),
    [t, embeddedFields, topicFields, numericFields, pinnedOnly, dashboardId, viewAs, filters, dateRange]
  );
  // What this person can add a filter on themselves: a key only an Open filter offers takes no other.
  const properties = useMemo(() => {
    const names = new Set(pinnedOnly.map(({ name }) => name));
    return allProperties.filter((property) => !names.has(property.id));
  }, [allProperties, pinnedOnly]);
  const toolbarFilters = useMemo(() => toToolbarFilters(personalFilters), [personalFilters]);
  const labelOf = useMemo(() => {
    const labels = new Map<string, string>(
      allProperties.map((property: TFilterProperty) => [property.id, getChipLabel(property)])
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
