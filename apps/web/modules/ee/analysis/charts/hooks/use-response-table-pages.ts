"use client";

import { hashKey, useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { retryUnlessClientError } from "@/modules/api/lib/v3-client";
import { takeChartDataTurn } from "@/modules/ee/analysis/dashboards/lib/chart-data-queue";
import type { TResponseTablePageInput } from "@/modules/ee/analysis/lib/chart-resources";
import type { TResponseTablePage } from "@/modules/ee/analysis/lib/response-table/pages";
import type { TResponseTableQuery, TResponseTableSort } from "@/modules/ee/analysis/lib/response-table/query";

/**
 * A Response table's pages and the order this person reads them in. The order is theirs alone and lasts as
 * long as the table is on screen; changing it starts from the first page.
 */
export const useResponseTablePages = <TPage extends TResponseTablePage>({
  queryKey,
  query,
  readPage,
  firstPage,
}: Readonly<{
  /** Names everything the rows depend on but the order. */
  queryKey: readonly unknown[];
  query: TResponseTableQuery;
  readPage: (input: TResponseTablePageInput & { signal: AbortSignal }) => Promise<TPage>;
  /** The first page in the table's own order, when it is already there (the builder's preview). */
  firstPage?: TPage;
}>) => {
  const [chosenSort, setChosenSort] = useState<TResponseTableSort | null>(null);
  // An editor can remove the column this person sorted by.
  const sort = chosenSort && query.columns.some(({ id }) => id === chosenSort.columnId) ? chosenSort : null;

  const pages = useInfiniteQuery({
    queryKey: [...queryKey, { sort }],
    queryFn: ({ pageParam, signal }) =>
      takeChartDataTurn(signal, () =>
        readPage({ sort: sort ?? undefined, cursor: pageParam ?? undefined, signal })
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.table.nextCursor,
    // While another order loads the rows stay; other filters or dates load like any chart.
    placeholderData: (previous, previousQuery) =>
      previousQuery && hashKey(previousQuery.queryKey.slice(0, -1)) === hashKey(queryKey)
        ? previous
        : undefined,
    retry: retryUnlessClientError(1),
    ...(firstPage && !sort
      ? { initialData: { pages: [firstPage], pageParams: [null] }, staleTime: Number.POSITIVE_INFINITY }
      : {}),
  });

  return { pages, sort, setSort: setChosenSort };
};
