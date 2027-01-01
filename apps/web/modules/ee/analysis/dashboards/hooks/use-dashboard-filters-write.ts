"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import {
  type TAppDashboard,
  getChartApiErrorMessage,
  isStaleDashboardError,
  replaceDashboard,
} from "@/modules/ee/analysis/lib/api-client";
import { chartKeys, dashboardKeys } from "@/modules/ee/analysis/lib/query";
import { type TToastAction, actionToast } from "@/modules/ui/components/action-toast";
import type { TLockedDashboardFilter, TOpenDashboardFilter } from "../lib/dashboard-filters";
import { toSavedWidgets } from "../lib/stale-save";

/** The filters an editor saves on the dashboard: a list left out stays as it is. */
type TSavedFilters = { filters?: TLockedDashboardFilter[]; openFilters?: TOpenDashboardFilter[] };

/** What to save, or how to work it out from the dashboard as it is when the save starts. */
type TFiltersToSave = TSavedFilters | ((current: TAppDashboard) => TSavedFilters);

/**
 * Saves a dashboard's own filters, the locked ones, the Open ones or both, without entering Edit mode: a
 * whole-dashboard write that keeps the name and widgets as they are. `save` returns the dashboard as saved. Saves
 * run one after another: each starts from what the one before it wrote, or the server would refuse it as stale.
 */
export const useDashboardFiltersWrite = ({
  dashboard,
  beginWrite,
  endWrite,
}: Readonly<{ dashboard: TAppDashboard; beginWrite: () => void; endWrite: () => void }>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const lastWrite = useRef<Promise<unknown>>(Promise.resolve());

  const write = useCallback(
    async (toSave: TFiltersToSave, success: string, undo?: TToastAction): Promise<TAppDashboard | null> => {
      beginWrite();
      // Returned after `finally`: the dependency lint does not see a call in a `finally` that follows a
      // `return`, and would then ask to drop `endWrite`.
      let saved: TAppDashboard | null = null;
      try {
        // The dashboard as last read or written, so a write right after another (an undo) is not stale.
        const current =
          queryClient.getQueryData<TAppDashboard>(dashboardKeys.detail(dashboard.id)) ?? dashboard;
        const next = typeof toSave === "function" ? toSave(current) : toSave;
        const written = await replaceDashboard(dashboard.id, {
          name: current.name,
          expectedUpdatedAt: current.updatedAt,
          widgets: toSavedWidgets(current.widgets),
          ...next,
        });
        queryClient.setQueryData(dashboardKeys.detail(dashboard.id), written);
        // Only a locked filter changes what the server answers; Open ones are sent by whoever reads.
        if (next.filters && next.filters !== current.filters)
          await queryClient.invalidateQueries({ queryKey: chartKeys.allData() });
        if (undo) actionToast.success(success, { duration: 6000, action: undo });
        else toast.success(success);
        saved = written;
      } catch (error) {
        if (isStaleDashboardError(error)) {
          // Someone changed the dashboard meanwhile: read it again so the next try starts from theirs.
          await queryClient.invalidateQueries({ queryKey: dashboardKeys.detail(dashboard.id) });
          toast.error(t("workspace.analysis.dashboards.dashboard_filters_stale"));
        } else {
          toast.error(
            getChartApiErrorMessage(error, t("workspace.analysis.dashboards.dashboard_filters_failed"))
          );
        }
      } finally {
        endWrite();
      }
      return saved;
    },
    [beginWrite, dashboard, endWrite, queryClient, t]
  );

  const save = useCallback(
    (...args: Parameters<typeof write>): ReturnType<typeof write> => {
      const next = lastWrite.current.then(() => write(...args));
      lastWrite.current = next;
      return next;
    },
    [write]
  );

  return { save };
};
