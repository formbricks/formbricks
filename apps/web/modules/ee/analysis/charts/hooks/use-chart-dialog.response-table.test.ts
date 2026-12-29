/**
 * @vitest-environment jsdom
 */
import { baseProps, mockRouterPush, renderHook, useChartDialog } from "./__mocks__/use-chart-dialog-setup";
import { act } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush }),
  usePathname: () => "/other-page",
}));

const filters = [{ member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] }];
const count: TChartQuery = { measures: ["FeedbackRecords.count"], filters };
const columns = [{ id: "column-1", type: "field", field: "FeedbackRecords.collectedAt" }];

describe("switching between a Response table and the other chart types", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("the table takes the filters along, and the chart comes back as it was", () => {
    const { result } = renderHook(() => useChartDialog(baseProps));
    act(() => result.current.handleChartGenerated({ query: count, chartType: "bar", data: [] }));

    act(() => result.current.handleChartTypeChange("response_table"));
    // A new table starts with when each response came in, so it has something to run at once.
    expect(result.current.chartData).toEqual({ query: { columns, filters }, chartType: "response_table" });

    const table = { columns, filters } as TChartQuery;
    act(() => result.current.handleChartGenerated({ query: table, chartType: "response_table", data: [] }));
    act(() => result.current.handleChartTypeChange("big_number"));
    // Awaiting its first run: a query of the new type, and no rows of the old one.
    expect(result.current.chartData).toEqual({ query: count, chartType: "big_number" });

    act(() => result.current.handleChartTypeChange("response_table"));
    expect(result.current.chartData).toEqual({ query: table, chartType: "response_table" });
  });

  test("an edit that has not run yet is still there after a switch away and back", () => {
    const { result } = renderHook(() => useChartDialog(baseProps));
    act(() => result.current.handleChartTypeChange("response_table"));
    const table = { columns } as TChartQuery;
    act(() => result.current.handleDraftChange(table));
    act(() => result.current.handleChartTypeChange("bar"));
    act(() => result.current.handleDraftChange(undefined));
    act(() => result.current.handleChartTypeChange("response_table"));
    expect(result.current.initialQuery).toEqual(table);
  });
});
