"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DashboardDateFilter } from "@/modules/ee/analysis/dashboards/components/dashboard-date-filter";
import { SharedFilterConfirm } from "@/modules/ee/analysis/dashboards/components/shared-filter-confirm";
import type { useDashboardToolbarFilters } from "@/modules/ee/analysis/dashboards/hooks/use-dashboard-toolbar-filters";
import type { useSharedDashboardFilters } from "@/modules/ee/analysis/dashboards/hooks/use-shared-dashboard-filters";
import type { TDashboardDateFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import type { TAppDashboard } from "@/modules/ee/analysis/lib/api-client";
import { TableToolbar } from "@/modules/ui/components/table-toolbar";

/**
 * The same table toolbar the responses page has: a Dashboard Viewer's own access conditions (locked for
 * them), the filters an editor locked for everyone, the Open ones they pinned, then this person's own
 * filters, with the date range — always this person's own — beside the Filter button.
 */
export function DashboardFilterToolbar({
  toolbar,
  sharedFilters,
  onClearFilters,
  viewerAccess,
  dateFilter,
  onDateFilterChange,
}: Readonly<{
  toolbar: ReturnType<typeof useDashboardToolbarFilters>;
  sharedFilters: ReturnType<typeof useSharedDashboardFilters>;
  onClearFilters: () => void;
  viewerAccess: TAppDashboard["viewerAccess"];
  dateFilter: TDashboardDateFilter | null;
  onDateFilterChange: (filter: TDashboardDateFilter | null) => void;
}>) {
  const { t } = useTranslation();
  const { locked, openFilters, scope, confirmation } = sharedFilters;

  // A Dashboard Viewer's data access (ENG-7372, ENG-7478): their conditions as chips locked for them.
  const toolbarLocked = useMemo(() => {
    const forYou = (viewerAccess?.chips ?? []).map((chip) => ({
      label: chip.label,
      value: chip.values.length > 0 ? chip.values.join(", ") : "—",
      hint: t("workspace.analysis.dashboards.locked_for_you_hint", { attribute: chip.attributeLabel }),
    }));
    if (forYou.length === 0) return locked;
    return { ...locked, forYou };
  }, [viewerAccess?.chips, locked, t]);

  return (
    <>
      <TableToolbar
        filter={{
          properties: toolbar.properties,
          filters: toolbar.filters,
          onFiltersChange: toolbar.setFilters,
          locked: toolbarLocked,
          openFilters,
          scope,
          onClearAll: onClearFilters,
          clearAllLabel: t("workspace.analysis.dashboards.clear_my_filters"),
          clearAllHint: t("workspace.analysis.dashboards.clear_my_filters_hint"),
          simpleRules: true,
        }}
        controls={<DashboardDateFilter value={dateFilter} onChange={onDateFilterChange} />}
      />
      {confirmation.pendingChange && (
        <SharedFilterConfirm
          change={confirmation.pendingChange}
          onConfirm={confirmation.accept}
          onCancel={confirmation.cancel}
        />
      )}
    </>
  );
}
