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
  mockUpdateChart,
  renderHook,
  sampleChartData,
  setHookReady,
  useChartDialog,
} from "./__mocks__/use-chart-dialog-setup";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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

  describe("handleAddToDashboard - cleanup behavior", () => {
    test("cleans up newly created chart when widget add fails", async () => {
      mockCreateChart.mockResolvedValue({ id: NEW_CHART_ID });
      mockAddDashboardWidget.mockRejectedValue(new Error("boom"));
      mockDeleteChart.mockResolvedValue(undefined);

      const { result } = renderHook(() => useChartDialog(baseProps));

      setHookReady(result);
      act(() => {
        result.current.setSelectedDashboardId(DASHBOARD_ID);
      });
      await act(async () => {
        await result.current.handleAddToDashboard();
      });

      expect(mockCreateChart).toHaveBeenCalledTimes(1);
      expect(mockAddDashboardWidget).toHaveBeenCalledWith(DASHBOARD_ID, { chartId: NEW_CHART_ID });
      expect(mockDeleteChart).toHaveBeenCalledWith(NEW_CHART_ID);
    });

    test("does not delete pre-existing chart when widget add fails", async () => {
      mockAddDashboardWidget.mockRejectedValue(new Error("boom"));

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          chartId: CHART_ID,
        })
      );

      // Pre-existing chart has currentChartId set via init. Skip the load-chart branch
      // by providing initialChart so the effect short-circuits.
      act(() => {
        result.current.setCurrentChartId(CHART_ID);
        result.current.handleChartGenerated(sampleChartData);
        result.current.setChartName("My Chart");
        result.current.setSelectedDashboardId(DASHBOARD_ID);
      });

      await act(async () => {
        await result.current.handleAddToDashboard();
      });

      expect(mockCreateChart).not.toHaveBeenCalled();
      expect(mockDeleteChart).not.toHaveBeenCalled();
      expect(mockToastError).toHaveBeenCalled();
    });
  });

  describe("handleAddToDashboard - validation", () => {
    test("toasts and skips when name is empty for new chart", async () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.handleChartGenerated(sampleChartData);
        result.current.setSelectedDashboardId(DASHBOARD_ID);
      });

      await act(async () => {
        await result.current.handleAddToDashboard();
      });

      expect(mockToastError).toHaveBeenCalledWith("workspace.analysis.charts.please_enter_chart_name");
      expect(mockCreateChart).not.toHaveBeenCalled();
      expect(mockAddDashboardWidget).not.toHaveBeenCalled();
    });

    test("toasts when no dashboard selected", async () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      setHookReady(result);
      await act(async () => {
        await result.current.handleAddToDashboard();
      });

      expect(mockToastError).toHaveBeenCalledWith("workspace.analysis.charts.please_select_dashboard");
      expect(mockAddDashboardWidget).not.toHaveBeenCalled();
    });

    test("toasts when no directory available for new chart creation", async () => {
      const { result } = renderHook(() =>
        useChartDialog({
          open: true,
          onOpenChange: vi.fn(),
          workspaceId: WORKSPACE_ID,
          directories: [],
        })
      );

      setHookReady(result);
      act(() => {
        result.current.setSelectedDashboardId(DASHBOARD_ID);
      });

      await act(async () => {
        await result.current.handleAddToDashboard();
      });

      expect(mockToastError).toHaveBeenCalledWith("workspace.analysis.charts.select_data_source_first");
      expect(mockCreateChart).not.toHaveBeenCalled();
    });
  });

  describe("handleChartGenerated", () => {
    test("prefills chart name from suggestedName when name is empty", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "Responses by Source",
        });
      });

      expect(result.current.chartName).toBe("Responses by Source");
    });

    test("does not overwrite an existing chart name with suggestedName", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.setChartName("Custom Chart");
      });

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "Responses by Source",
        });
      });

      expect(result.current.chartName).toBe("Custom Chart");
    });

    test("replaces a previously suggested name when the chart is regenerated", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "Responses by Source",
        });
      });

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "NPS by Week",
        });
      });

      expect(result.current.chartName).toBe("NPS by Week");
    });

    test("keeps a user-edited name when the chart is regenerated", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "Responses by Source",
        });
      });

      act(() => {
        result.current.setChartName("My Custom Name");
      });

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "NPS by Week",
        });
      });

      expect(result.current.chartName).toBe("My Custom Name");
    });

    test("preserves custom chart name when user types before delayed AI response completes", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.setChartName("User Typed Name");
      });

      act(() => {
        result.current.handleChartGenerated({
          ...sampleChartData,
          suggestedName: "AI Generated Name",
        });
      });

      expect(result.current.chartName).toBe("User Typed Name");
    });

    test("preserves the user's name even when invoked through a stale closure", () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      // Captured before the user types — like a consumer holding the callback across renders
      // while the AI request is in flight.
      const staleHandleChartGenerated = result.current.handleChartGenerated;

      act(() => {
        result.current.setChartName("User Typed Name");
      });

      act(() => {
        staleHandleChartGenerated({
          ...sampleChartData,
          suggestedName: "AI Generated Name",
        });
      });

      expect(result.current.chartName).toBe("User Typed Name");
    });
  });

  describe("savedChartName", () => {
    test("holds the loaded chart name and stays stable while the user renames", async () => {
      mockGetChart.mockResolvedValue({
        id: CHART_ID,
        name: "Loaded Chart",
        type: "bar",
        query: sampleChartData.query,
        feedbackDirectoryId: DIRECTORY_ID,
      });
      mockGetChartData.mockResolvedValue({
        rows: [],
        optionLabels: {},
        fieldLabels: {},
        query: sampleChartData.query,
      });

      const { result } = renderHook(() => useChartDialog({ ...baseProps, chartId: CHART_ID }));

      await waitFor(() => {
        expect(result.current.savedChartName).toBe("Loaded Chart");
      });
      expect(result.current.chartName).toBe("Loaded Chart");

      act(() => {
        result.current.setChartName("Renamed Chart");
      });

      expect(result.current.chartName).toBe("Renamed Chart");
      expect(result.current.savedChartName).toBe("Loaded Chart");
    });

    test("resets savedChartName when the dialog is closed without saving", async () => {
      mockGetChart.mockResolvedValue({
        id: CHART_ID,
        name: "Loaded Chart",
        type: "bar",
        query: sampleChartData.query,
        feedbackDirectoryId: DIRECTORY_ID,
      });
      mockGetChartData.mockResolvedValue({
        rows: [],
        optionLabels: {},
        fieldLabels: {},
        query: sampleChartData.query,
      });

      const onOpenChange = vi.fn();
      const { result } = renderHook(() => useChartDialog({ ...baseProps, onOpenChange, chartId: CHART_ID }));

      await waitFor(() => {
        expect(result.current.savedChartName).toBe("Loaded Chart");
      });

      act(() => {
        result.current.handleClose();
      });

      expect(result.current.savedChartName).toBe("");
      expect(result.current.chartName).toBe("");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    test("keeps savedChartName empty when opening in create mode", async () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      await waitFor(() => {
        expect(result.current.savedChartName).toBe("");
      });
    });
  });

  describe("handleSaveChart - validation + error paths", () => {
    test("toasts when chartName is empty", async () => {
      const { result } = renderHook(() => useChartDialog(baseProps));

      act(() => {
        result.current.handleChartGenerated(sampleChartData);
      });

      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockToastError).toHaveBeenCalledWith("workspace.analysis.charts.please_enter_chart_name");
      expect(mockCreateChart).not.toHaveBeenCalled();
    });

    test("toasts when create fails on the create branch", async () => {
      mockCreateChart.mockRejectedValue(new Error("create-failed"));

      const { result } = renderHook(() => useChartDialog(baseProps));

      setHookReady(result);
      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockToastError).toHaveBeenCalledWith("create-failed");
      expect(mockAddDashboardWidget).not.toHaveBeenCalled();
    });

    test("toasts when update fails on the update branch", async () => {
      mockUpdateChart.mockRejectedValue(new Error("update-failed"));

      const { result } = renderHook(() =>
        useChartDialog({
          ...baseProps,
          chartId: CHART_ID,
        })
      );

      // Skip async load-chart branch by setting currentChartId directly
      act(() => {
        result.current.setCurrentChartId(CHART_ID);
        result.current.handleChartGenerated(sampleChartData);
        result.current.setChartName("My Chart");
      });

      await act(async () => {
        await result.current.handleSaveChart();
      });

      expect(mockUpdateChart).toHaveBeenCalledTimes(1);
      expect(mockToastError).toHaveBeenCalledWith("update-failed");
    });
  });
});
