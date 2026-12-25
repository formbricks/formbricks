"use client";

import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { useFileDownload } from "@/modules/api/hooks/use-file-download";
import {
  type TChartDateRangeInput,
  fetchDashboardExport,
  getChartApiErrorMessage,
} from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { useDashboardViewAs } from "./dashboard-view-as";

/** Download what the dashboard shows this person right now, as an Excel file. */
export const useDownloadDashboard = ({
  dashboardId,
  dateRange,
  filters,
}: Readonly<{
  dashboardId: string;
  dateRange: TChartDateRangeInput | null;
  /** Every filter the charts are read with, the picks of the Open filters among them. */
  filters: readonly TDashboardFilterState[];
}>) => {
  const { t } = useTranslation();
  const viewAs = useDashboardViewAs();
  const { mutate, isPending } = useFileDownload((_input: void, signal) =>
    fetchDashboardExport({ dashboardId, viewAs, dateRange: dateRange ?? undefined, filters, signal })
  );
  const download = () =>
    mutate(undefined, {
      onSuccess: ({ fileName }) =>
        toast.success(t("workspace.analysis.dashboards.download_started", { fileName })),
      onError: (error) =>
        toast.error(getChartApiErrorMessage(error, t("workspace.analysis.dashboards.download_failed"))),
    });
  return { download, isDownloading: isPending };
};
