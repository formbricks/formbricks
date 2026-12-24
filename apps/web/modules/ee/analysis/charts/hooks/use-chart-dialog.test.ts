/**
 * @vitest-environment jsdom
 */
import {
  CHART_ID,
  DASHBOARD_ID,
  DIRECTORY_ID,
  NEW_CHART_ID,
  WORKSPACE_ID,
  baseProps,
  mockAddDashboardWidget,
  mockCreateChart,
  mockDeleteChart,
  mockGetChart,
  mockGetChartData,
  mockRouterPush,
  mockRouterRefresh,
  mockToastError,
  mockToastSuccess,
  mockUpdateChart,
  renderHook,
  sampleChartData,
  setHookReady,
  useChartDialog,
} from "./__mocks__/use-chart-dialog-setup";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TAppChart } from "@/modules/ee/analysis/lib/api-client";

let mockPathname = "/other-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, refresh: mockRouterRefresh }),
  usePathname: () => mockPathname,
}));

describe("useChartDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname = "/other-page";
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("handleSaveChart - create + auto-add", () => {
    test("creates chart and adds to dashboard on success without cleanup", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      mockAddDashboardWidget.mockResolvedValue({ id: "widget_1" });

      const onOpenChange = vi.fn();
      const onSuccess = vi.fn();
      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          onOpenChange,
          onSuccess,
          autoAddToDashboardId: DASHBOARD_ID,
        })
      );

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockCreateChart).toHaveBeenCalledTimes(1);
      expect(mockAddDashboardWidget).toHaveBeenCalledWith(DASHBOARD_ID, { chartId: NEW_CHART_ID });
      expect(mockDeleteChart).not.toHaveBeenCalled();
      expect(mockToastSuccess).toHaveBeenCalledWith("workspace.analysis.charts.chart_added_to_dashboard");
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(mockRouterPush).toHaveBeenCalledWith(`/workspaces/${WORKSPACE_ID}/dashboards/${DASHBOARD_ID}`);
      expect(mockRouterRefresh).not.toHaveBeenCalled();
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    test("skips navigation when already on the target dashboard page", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      mockAddDashboardWidget.mockResolvedValue({ id: "widget_1" });
      mockPathname = `/workspaces/${WORKSPACE_ID}/dashboards/${DASHBOARD_ID}`;

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          autoAddToDashboardId: DASHBOARD_ID,
        })
      );

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(mockRouterRefresh).not.toHaveBeenCalled();
    });

    test("cleans up newly created chart when auto-add fails", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      mockAddDashboardWidget.mockRejectedValue(new Error("boom"));
      mockDeleteChart.mockResolvedValue(undefined);

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          autoAddToDashboardId: DASHBOARD_ID,
        })
      );

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockCreateChart).toHaveBeenCalledTimes(1);
      expect(mockDeleteChart).toHaveBeenCalledWith(NEW_CHART_ID);
      expect(mockToastError).toHaveBeenCalled();
    });

    test("cleans up newly created chart when auto-add throws unexpectedly", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      mockAddDashboardWidget.mockRejectedValue(new Error("network down"));
      mockDeleteChart.mockResolvedValue(undefined);

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          autoAddToDashboardId: DASHBOARD_ID,
        })
      );

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockDeleteChart).toHaveBeenCalledWith(NEW_CHART_ID);
      expect(mockToastError).toHaveBeenCalledWith("network down");
    });

    test("does not delete pre-existing chart when auto-add fails on update path", async () => {
      mockUpdateChart.mockResolvedValue({ id: CHART_ID });
      mockAddDashboardWidget.mockRejectedValue(new Error("boom"));

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          chartId: CHART_ID,
          autoAddToDashboardId: DASHBOARD_ID,
        })
      );

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockUpdateChart).toHaveBeenCalledTimes(1);
      expect(mockCreateChart).not.toHaveBeenCalled();
      expect(mockDeleteChart).not.toHaveBeenCalled();
      expect(mockToastError).toHaveBeenCalled();
    });
  });

  describe("saving an edited chart", () => {
    const chartOf = (id: string, type: TAppChart["type"]) => ({
      id,
      name: `Chart ${id}`,
      type,
      config: {},
      feedbackDirectoryId: DIRECTORY_ID,
    });
    const loadedQuery = { measures: ["FeedbackRecords.count"] };

    test("sends the type and query only when they changed from the chart as loaded", async () => {
      mockGetChart.mockResolvedValue(chartOf(CHART_ID, "bar"));
      mockGetChartData.mockResolvedValue({ query: loadedQuery, rows: [] });
      mockUpdateChart.mockResolvedValue({ id: CHART_ID });

      const { result } = renderHook(() => useChartDialog({ ...baseProps, chartId: CHART_ID }));
      await waitFor(() => expect(result.current.chartData).not.toBeNull());
      act(() => result.current.setChartName("Renamed"));
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockUpdateChart.mock.calls[0][1]).toEqual({ name: "Renamed", config: {} });
    });

    test("renames a chart whose data cannot load, sending the name alone even after a type was picked", async () => {
      mockGetChart.mockResolvedValue({ ...chartOf(CHART_ID, "bar"), query: loadedQuery });
      mockGetChartData.mockRejectedValue(
        new V3ApiError({ status: 403, detail: "You are not authorized to use this Feedback Dataset" })
      );
      mockUpdateChart.mockResolvedValue({ id: CHART_ID });

      const { result } = renderHook(() => useChartDialog({ ...baseProps, chartId: CHART_ID }));
      await waitFor(() => expect(result.current.canSaveDetailsOnly).toBe(true));
      expect(result.current.chartData).toBeNull();
      // Opened from a dashboard, with no initialChart: the builder still starts from the stored query.
      expect(result.current.initialQuery).toEqual(loadedQuery);

      act(() => {
        result.current.setChartName("Renamed orphan");
        result.current.handleChartTypeChange("pie");
      });
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockUpdateChart).toHaveBeenCalledWith(CHART_ID, { name: "Renamed orphan" });
    });

    test("keeps the full editor when the data failed for another reason, and drops the error once a query runs", async () => {
      mockGetChart.mockResolvedValue({ ...chartOf(CHART_ID, "bar"), query: loadedQuery });
      mockGetChartData.mockRejectedValue(
        new V3ApiError({ status: 422, detail: "The date range spans too many buckets" })
      );

      const { result } = renderHook(() => useChartDialog({ ...baseProps, chartId: CHART_ID }));
      await waitFor(() => expect(result.current.chartLoadError).not.toBeNull());

      expect(result.current.isChartLoaded).toBe(true);
      expect(result.current.canSaveDetailsOnly).toBe(false);
      act(() => result.current.handleChartGenerated(sampleChartData));
      expect(result.current.chartLoadError).toBeNull();
    });

    test("offers no rename when the chart itself could not load", async () => {
      mockGetChart.mockRejectedValue(new Error("You are not authorized to access this chart"));

      const { result } = renderHook(() => useChartDialog({ ...baseProps, chartId: CHART_ID }));
      await waitFor(() => expect(result.current.chartLoadError).not.toBeNull());

      expect(result.current.canSaveDetailsOnly).toBe(false);
    });

    test("never compares a chart with the one opened before it, whose data loaded when its own did not", async () => {
      mockGetChart.mockImplementation((id: string) =>
        Promise.resolve(chartOf(id, id === CHART_ID ? "area" : "bar"))
      );
      mockGetChartData.mockImplementation(({ chartId }: { chartId: string }) => {
        if (chartId === CHART_ID) return Promise.resolve({ query: loadedQuery, rows: [] });
        return Promise.reject(new Error("no access to its dataset"));
      });
      mockUpdateChart.mockResolvedValue({ id: "chart-2" });

      let chartId = CHART_ID;
      const { result, rerender } = renderHook(() => useChartDialog({ ...baseProps, chartId }));
      await waitFor(() => expect(result.current.chartData).not.toBeNull());

      chartId = "chart-2";
      rerender();
      await waitFor(() => expect(mockGetChartData).toHaveBeenCalledTimes(2));
      // The user builds the first chart's area query again for the second chart, a bar, and saves.
      act(() => {
        result.current.handleChartGenerated({ query: loadedQuery, chartType: "area", data: [] });
        result.current.setChartName("Second");
      });
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockUpdateChart.mock.calls.at(-1)).toEqual([
        "chart-2",
        expect.objectContaining({ type: "area", query: loadedQuery }),
      ]);
    });
  });

  describe("closing clears the session", () => {
    // A chart left behind after a close is not just stale data: the next open renders one frame
    // still carrying it, and the unsaved-changes baseline captured on that frame concludes a fresh,
    // untouched builder already has work in it — which is how "Discard chart?" appeared on an
    // empty dialog nobody had touched.
    test("a successful save leaves nothing behind for the next open", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });

      const onOpenChange = vi.fn();
      const { result } = renderHook(() => useChartDialog({ ...baseProps, onOpenChange }));

      setHookReady(result);
      expect(result.current.chartName).toBe("My Chart");
      expect(result.current.chartData).not.toBeNull();

      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(result.current.chartName).toBe("");
      expect(result.current.chartData).toBeNull();
      expect(result.current.selectedChartType).toBeUndefined();
      expect(result.current.chartConfig).toEqual({});
    });

    test("handleClose clears it too, and does nothing mid-save", () => {
      const onOpenChange = vi.fn();
      const { result } = renderHook(() => useChartDialog({ ...baseProps, onOpenChange }));

      setHookReady(result);
      act(() => result.current.handleClose());

      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(result.current.chartName).toBe("");
      expect(result.current.chartData).toBeNull();
    });
  });

  describe("starting from a preset (ENG-3331)", () => {
    test("adopts the preset's chart type, display settings and name, and saves them", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() =>
        result.current.handleChartGenerated({
          query: { measures: ["FeedbackRecords.npsScore"] },
          chartType: "area",
          config: { areaDisplay: "line" },
          suggestedName: "NPS over time",
        })
      );

      expect(result.current.selectedChartType).toBe("area");
      expect(result.current.chartConfig).toEqual({ areaDisplay: "line" });
      expect(result.current.chartName).toBe("NPS over time");

      await act(async () => {
        await result.current.handleSaveChart();
      });
      expect(mockCreateChart).toHaveBeenCalledWith(
        expect.objectContaining({ type: "area", config: { areaDisplay: "line" } })
      );
    });

    test("an AI chart without display settings keeps the ones already set", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));
      act(() => result.current.setChartConfig({ barOrientation: "horizontal" }));
      act(() => result.current.handleChartGenerated(sampleChartData));
      expect(result.current.chartConfig).toEqual({ barOrientation: "horizontal" });
    });
  });
});
