"use client";

import { useQuery } from "@tanstack/react-query";
import { getDashboard } from "@/modules/ee/analysis/lib/api-client";
import { dashboardKeys } from "@/modules/ee/analysis/lib/query";
import { useDashboardViewAs } from "./dashboard-view-as";

/** One dashboard with its widgets and their charts — the frame the page draws before any data. */
export const useDashboard = (dashboardId: string) => {
  const viewAs = useDashboardViewAs();
  const queryKey = dashboardKeys.forViewer(dashboardKeys.detail(dashboardId), viewAs);
  return {
    ...useQuery({ queryKey, queryFn: ({ signal }) => getDashboard(dashboardId, signal, viewAs) }),
    queryKey,
  };
};
