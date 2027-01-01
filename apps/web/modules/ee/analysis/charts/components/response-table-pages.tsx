"use client";

import { type ReactNode, useEffect } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { ResponseTableView } from "@/modules/ee/analysis/charts/components/response-table-view";
import { useResponseTablePages } from "@/modules/ee/analysis/charts/hooks/use-response-table-pages";
import type { TResponseTablePage } from "@/modules/ee/analysis/lib/response-table/pages";

/**
 * A Response table that reads itself page by page: 25 rows, the next ones on "Load more", and from the first
 * page again in another order when a header is clicked. The dashboard and the builder's preview each say how a
 * page is read, and what stands in for the table while it loads, when it failed, and when it has no rows.
 */
export function ResponseTablePages<TPage extends TResponseTablePage>({
  loading,
  renderError,
  renderEmpty,
  ...input
}: Readonly<
  Parameters<typeof useResponseTablePages<TPage>>[0] & {
    loading: ReactNode;
    renderError: (error: unknown) => ReactNode;
    renderEmpty: (firstPage: TPage) => ReactNode;
  }
>) {
  const { t } = useTranslation();
  const { pages, sort, setSort } = useResponseTablePages<TPage>(input);

  // A failed order goes back to the one that worked, whose rows are still there to be read.
  const isReorderFailed = pages.isError && !pages.isFetchNextPageError && sort !== null;
  useEffect(() => {
    if (!isReorderFailed) return;
    toast.error(t("workspace.analysis.charts.response_table_sort_failed"));
    setSort(null);
  }, [isReorderFailed, setSort, t]);

  if (pages.isPending || isReorderFailed) return loading;
  // A failed page after the first keeps the rows already read; it is reported by the button that asked.
  if (!pages.data || (pages.isError && !pages.isFetchNextPageError)) return renderError(pages.error);

  const [firstPage] = pages.data.pages;
  if (firstPage.rows.length === 0) return renderEmpty(firstPage);

  const loadMore = async () => {
    const result = await pages.fetchNextPage();
    if (result.isFetchNextPageError)
      toast.error(t("workspace.analysis.charts.response_table_load_more_failed"));
  };

  return (
    <ResponseTableView
      columns={input.query.columns}
      pages={pages.data.pages}
      sort={sort}
      onSortChange={setSort}
      isReordering={pages.isPlaceholderData}
      hasNextPage={pages.hasNextPage}
      isFetchingNextPage={pages.isFetchingNextPage}
      onLoadMore={() => void loadMore()}
    />
  );
}
