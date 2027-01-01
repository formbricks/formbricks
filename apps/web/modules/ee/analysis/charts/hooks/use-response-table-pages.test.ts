/**
 * @vitest-environment jsdom
 */
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { dashboardQueryWrapper } from "@/modules/ee/analysis/dashboards/hooks/__fixtures__/dashboard-query-wrapper";
import type { TResponseTablePage } from "@/modules/ee/analysis/lib/response-table/pages";
import type { TResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import { useResponseTablePages } from "./use-response-table-pages";

const query: TResponseTableQuery = {
  columns: [
    { id: "when", type: "field", field: "FeedbackRecords.collectedAt" },
    { id: "nps", type: "answer", answerType: "nps", questionIds: ["nps"], label: "NPS" },
  ],
};

const page = (rowId: string, nextCursor: string | null): TResponseTablePage => ({
  rows: [{ nps: 9 }],
  table: { columns: [], sort: null, rowIds: [rowId], nextCursor, timeZone: "UTC" },
});

type TReadPage = Parameters<typeof useResponseTablePages>[0]["readPage"];
const readPage = vi.fn<TReadPage>();
const lastRead = () => {
  const input = readPage.mock.lastCall?.[0];
  return { sort: input?.sort, cursor: input?.cursor };
};

let wrapper: ReturnType<typeof dashboardQueryWrapper>;

beforeEach(() => {
  readPage.mockReset();
  wrapper = dashboardQueryWrapper(new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } }), null);
});

describe("useResponseTablePages", () => {
  test("reads the next page by cursor, and starts from the first one in another order", async () => {
    readPage.mockResolvedValueOnce(page("a", "cursor-2")).mockResolvedValueOnce(page("b", null));
    const { result } = renderHook(() => useResponseTablePages({ queryKey: ["table"], query, readPage }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.pages.isSuccess).toBe(true));
    expect(lastRead()).toEqual({ sort: undefined, cursor: undefined });
    // Read once before it changes: TanStack Query re-renders for the fields a render has used.
    expect(result.current.pages.data?.pages).toHaveLength(1);

    await act(async () => void (await result.current.pages.fetchNextPage()));
    expect(lastRead()).toEqual({ sort: undefined, cursor: "cursor-2" });
    await waitFor(() => expect(result.current.pages.data?.pages).toHaveLength(2));

    readPage.mockResolvedValueOnce(page("c", null));
    act(() => result.current.setSort({ columnId: "nps", direction: "asc" }));
    // The rows stay on screen until the new order is there.
    expect(result.current.pages.isPlaceholderData).toBe(true);
    await waitFor(() => expect(result.current.pages.isPlaceholderData).toBe(false));
    expect(lastRead()).toEqual({ sort: { columnId: "nps", direction: "asc" }, cursor: undefined });
    expect(result.current.pages.data?.pages.map(({ table }) => table.rowIds)).toEqual([["c"]]);
  });

  test("other filters load like any chart: nothing of the old rows stays", async () => {
    readPage.mockResolvedValue(page("a", null));
    const { result, rerender } = renderHook(
      ({ filter }) => useResponseTablePages({ queryKey: ["table", filter], query, readPage }),
      { wrapper, initialProps: { filter: "App" } }
    );
    await waitFor(() => expect(result.current.pages.isSuccess).toBe(true));
    rerender({ filter: "Web" });
    expect(result.current.pages.isPending).toBe(true);
  });

  test("a first page already there is not read again", () => {
    const { result } = renderHook(
      () => useResponseTablePages({ queryKey: ["table"], query, readPage, firstPage: page("a", null) }),
      { wrapper }
    );
    expect(result.current.pages.data?.pages).toHaveLength(1);
    expect(readPage).not.toHaveBeenCalled();
  });

  test("goes back to the table's order once an editor removed the column sorted by", async () => {
    readPage.mockResolvedValue(page("a", null));
    const { result, rerender } = renderHook(
      ({ columns }) => useResponseTablePages({ queryKey: ["table"], query: { columns }, readPage }),
      { wrapper, initialProps: { columns: query.columns } }
    );
    act(() => result.current.setSort({ columnId: "nps", direction: "desc" }));
    await waitFor(() => expect(lastRead().sort).toEqual({ columnId: "nps", direction: "desc" }));
    rerender({ columns: [query.columns[0]] });
    expect(result.current.sort).toBeNull();
  });
});
