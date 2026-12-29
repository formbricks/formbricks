"use client";

import { useTranslation } from "react-i18next";
import type { TV3ResponseTable } from "@/app/api/v3/charts/lib/resources";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import { ResponseTablePages } from "@/modules/ee/analysis/charts/components/response-table-pages";
import { getChartApiErrorMessage, previewChart } from "@/modules/ee/analysis/lib/api-client";
import { chartKeys } from "@/modules/ee/analysis/lib/query";
import type { TResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";

interface ResponseTablePreviewProps {
  workspaceId: string;
  feedbackDirectoryId: string;
  query: TResponseTableQuery;
  showEmptyResponses: boolean;
  /** The first page, which the form's own run read. */
  rows: TChartDataRow[];
  table: TV3ResponseTable;
}

/** The table being built, with real rows. It sorts and pages as it will on a dashboard; neither is saved. */
export function ResponseTablePreview({
  workspaceId,
  feedbackDirectoryId,
  query,
  showEmptyResponses,
  rows,
  table,
}: Readonly<ResponseTablePreviewProps>) {
  const { t } = useTranslation();
  return (
    <ResponseTablePages
      // Each run starts over: from the page it read, in the table's own order.
      key={JSON.stringify([query, table.rowIds])}
      queryKey={[...chartKeys.allData(), "preview", workspaceId, feedbackDirectoryId, query, table, rows]}
      query={query}
      firstPage={{ rows, table }}
      readPage={async ({ sort, ...input }) => {
        const page = await previewChart({
          workspaceId,
          datasetId: feedbackDirectoryId,
          type: "response_table",
          query: sort ? { ...query, sort } : query,
          config: { showEmptyValues: showEmptyResponses },
          ...input,
        });
        if (!page.table) throw new Error("The preview is not a Response table.");
        return { rows: page.rows, table: page.table };
      }}
      loading={<LoadingSpinner />}
      renderError={(error) => (
        <p className="px-6 text-center text-sm text-red-600">
          {getChartApiErrorMessage(error, t("workspace.analysis.charts.failed_to_execute_query"))}
        </p>
      )}
      renderEmpty={() => <ChartEmptyState message={t("workspace.analysis.charts.no_data_returned")} />}
    />
  );
}
