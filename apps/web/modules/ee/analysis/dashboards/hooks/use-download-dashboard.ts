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
  dashboardName,
  dateRange,
  filters,
}: Readonly<{
  dashboardId: string;
  dashboardName: string;
  dateRange: TChartDateRangeInput | null;
  /** Every filter the charts are read with, the picks of the Open filters among them. */
  filters: readonly TDashboardFilterState[];
}>) => {
  const { t } = useTranslation();
  const viewAs = useDashboardViewAs();
  const { mutateAsync, isPending } = useFileDownload((_input: void, signal) =>
    fetchDashboardExport({ dashboardId, viewAs, dateRange: dateRange ?? undefined, filters, signal })
  );
  // Reading a big dashboard takes seconds, so the toast is there from the click and says how it ended.
  const download = async () => {
    const id = toast.loading(
      t("workspace.analysis.dashboards.download_preparing", { fileName: `${dashboardName}.xlsx` })
    );
    try {
      const { fileName } = await mutateAsync();
      toast.success(t("workspace.analysis.dashboards.download_started", { fileName }), { id });
    } catch (error) {
      // Leaving the page takes the request back, which is no failure to report.
      if (error instanceof DOMException && error.name === "AbortError") toast.dismiss(id);
      else {
        toast.error(getChartApiErrorMessage(error, t("workspace.analysis.dashboards.download_failed")), {
          id,
        });
      }
    }
  };
  return { download, isDownloading: isPending };
};
