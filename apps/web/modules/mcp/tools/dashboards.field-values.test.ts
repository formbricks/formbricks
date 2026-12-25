import {
  CHART_ID,
  DASHBOARD_ID,
  DATASET_ID,
  WORKSPACE_ID,
  call,
  createToolServer,
} from "./__mocks__/dashboards-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getV3ChartData, previewV3Chart } from "@/app/api/v3/charts/lib/data-operations";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { listV3DashboardFilterFields } from "@/app/api/v3/dashboards/lib/filter-fields-operations";
import { listV3DashboardFilterValues } from "@/app/api/v3/dashboards/lib/filter-values-operations";
import { successResponse } from "@/app/api/v3/lib/response";
import { getMcpChartReportingTimeZone } from "./chart-time-zone";
import {
  ZMcpGetChartDataInput,
  ZMcpGetChartDataOutput,
  ZMcpListDashboardFilterValuesInput,
} from "./dashboard-schemas";

describe("relative chart date ranges", () => {
  const NOW = new Date("2026-11-24T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.mocked(getMcpChartReportingTimeZone).mockResolvedValue("UTC");
    vi.mocked(getV3ChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(getV3DashboardChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(listV3DashboardFilterValues).mockResolvedValue(
      successResponse({ values: [], hasMore: false }, { requestId: "req" })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("get_chart_data sends the resolved inclusive days, never the relative object, to the v3 query", async () => {
    const result = await call("get_chart_data", { chartId: CHART_ID, dateRange: { last: 8, unit: "week" } }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);

    expect(result.isError).toBeFalsy();
    expect(getV3ChartData).toHaveBeenCalledWith(
      expect.objectContaining({ chartId: CHART_ID, query: { from: "2026-09-30", to: "2026-11-24" } })
    );
    expect(vi.mocked(getV3ChartData).mock.calls[0][0].query).not.toHaveProperty("last");
  });

  test("ends the window on the organization's today, read for the chart it names", async () => {
    // 20:00 UTC on the 24th is already the 25th in Tokyo.
    vi.setSystemTime(new Date("2026-11-24T20:00:00.000Z"));
    vi.mocked(getMcpChartReportingTimeZone).mockResolvedValue("Asia/Tokyo");

    await call("get_chart_data", { chartId: CHART_ID, dateRange: { last: 1, unit: "day" } }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);

    expect(getMcpChartReportingTimeZone).toHaveBeenCalledExactlyOnceWith({ chartId: CHART_ID });
    expect(getV3ChartData).toHaveBeenCalledWith(
      expect.objectContaining({ query: { from: "2026-11-25", to: "2026-11-25" } })
    );
  });

  test("a preset still reaches the v3 query as { dateRange }, unchanged", async () => {
    await call("get_chart_data", { chartId: CHART_ID, dateRange: "last 7 days" }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);

    expect(getV3ChartData).toHaveBeenCalledWith(
      expect.objectContaining({ chartId: CHART_ID, query: { dateRange: "last 7 days" } })
    );
    // A preset is resolved by the v3 operation in the organization's zone; the tool reads nothing.
    expect(getMcpChartReportingTimeZone).not.toHaveBeenCalled();
  });

  test("preview_chart sends the resolved days as its body's dateRange", async () => {
    await call(
      "preview_chart",
      {
        workspaceId: WORKSPACE_ID,
        datasetId: DATASET_ID,
        type: "bar",
        query: { measures: ["FeedbackRecords.count"] },
        dateRange: { last: 3, unit: "month" },
      },
      ["dashboards:read", "feedbackRecords:read"]
    );

    expect(previewV3Chart).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ dateRange: { from: "2026-08-24", to: "2026-11-24" } }),
      })
    );
    expect(vi.mocked(previewV3Chart).mock.calls[0][0].body.dateRange).not.toHaveProperty("last");
    expect(getMcpChartReportingTimeZone).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID });
  });

  test("list_dashboard_filter_values sends the resolved days to its v3 query", async () => {
    await call(
      "list_dashboard_filter_values",
      {
        dashboardId: DASHBOARD_ID,
        field: "FeedbackRecords.sourceName",
        dateRange: { last: 60, unit: "day" },
      },
      ["dashboards:read", "feedbackRecords:read"]
    );

    expect(listV3DashboardFilterValues).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ from: "2026-09-26", to: "2026-11-24" }),
      })
    );
    expect(getMcpChartReportingTimeZone).toHaveBeenCalledWith({ dashboardId: DASHBOARD_ID });
  });
});

describe("get_chart_data schemas (S1)", () => {
  const filter = (value: string) => [
    { field: "FeedbackRecords.sourceName", operator: "equals", values: [value] },
  ];

  test("dashboardId is optional, and filters need one", () => {
    expect(ZMcpGetChartDataInput.safeParse({ chartId: CHART_ID }).success).toBe(true);
    expect(ZMcpGetChartDataInput.safeParse({ chartId: CHART_ID, filters: filter("Web") }).success).toBe(
      false
    );
  });

  test("filter values go through the same text rules as picks, which refuse a NUL byte", () => {
    const input = (value: string) => ({
      dashboardId: DASHBOARD_ID,
      chartId: CHART_ID,
      filters: filter(value),
    });
    expect(ZMcpGetChartDataInput.safeParse(input("Web")).success).toBe(true);
    expect(ZMcpGetChartDataInput.safeParse(input("We\u0000b")).success).toBe(false);
  });

  test("the output keeps the old shape and adds unfilterableFilters only as an optional field", () => {
    const base = { rows: [], optionLabels: {}, fieldLabels: {}, memberLabels: {}, query: {} };
    expect(ZMcpGetChartDataOutput.safeParse({ data: base }).success).toBe(true);
    expect(ZMcpGetChartDataOutput.safeParse({ data: { ...base, unfilterableFilters: [] } }).success).toBe(
      true
    );
  });
});

describe("list_dashboard_filter_values", () => {
  const FIELD = "FeedbackRecords.sourceName";
  const VALUES = { values: [{ value: "Web" }], hasMore: false };

  beforeEach(() => {
    vi.mocked(listV3DashboardFilterValues).mockResolvedValue(successResponse(VALUES, { requestId: "req" }));
  });

  test("lists a dashboard filter's values through its dashboard, with the date range, picks and search", async () => {
    const result = await call(
      "list_dashboard_filter_values",
      {
        dashboardId: DASHBOARD_ID,
        field: FIELD,
        dateRange: "last_7_days",
        filters: [{ field: "FeedbackRecords.metadataDevice", operator: "equals", values: ["Pro"] }],
        search: "we",
      },
      ["dashboards:read", "feedbackRecords:read"]
    );

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: VALUES });
    expect(listV3DashboardFilterValues).toHaveBeenCalledWith(
      expect.objectContaining({
        dashboardId: DASHBOARD_ID,
        filterId: "f1",
        query: {
          dateRange: "last_7_days",
          rules: { f1: "equals:FeedbackRecords.sourceName", f2: "equals:FeedbackRecords.metadataDevice" },
          picks: { f2: ["Pro"] },
          search: "we",
        },
      })
    );
  });

  test("a Dashboard viewer lists values under dashboards:read alone, as it reads the dashboard's charts", async () => {
    const result = await call(
      "list_dashboard_filter_values",
      { dashboardId: DASHBOARD_ID, field: FIELD },
      ["dashboards:read"],
      true
    );

    expect(result.isError).toBeFalsy();
    expect(listV3DashboardFilterValues).toHaveBeenCalledTimes(1);
  });

  test("anyone else also needs feedbackRecords:read, since the values are what respondents answered", async () => {
    const result = await call("list_dashboard_filter_values", { dashboardId: DASHBOARD_ID, field: FIELD }, [
      "dashboards:read",
    ]);

    expect(result.isError).toBe(true);
    expect(listV3DashboardFilterValues).not.toHaveBeenCalled();
  });

  test("its input is strict, takes only equals and notEquals, and is read-only", () => {
    expect(
      ZMcpListDashboardFilterValuesInput.safeParse({ dashboardId: DASHBOARD_ID, field: FIELD }).success
    ).toBe(true);
    expect(
      ZMcpListDashboardFilterValuesInput.safeParse({
        dashboardId: DASHBOARD_ID,
        field: FIELD,
        operator: "contains",
      }).success
    ).toBe(false);
    expect(
      ZMcpListDashboardFilterValuesInput.safeParse({
        dashboardId: DASHBOARD_ID,
        field: FIELD,
        workspaceId: WORKSPACE_ID,
      }).success
    ).toBe(false);
    const tool = createToolServer().get("list_dashboard_filter_values");
    expect(tool?.config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});

describe("list_dashboard_filter_fields", () => {
  const FIELDS = {
    fields: [{ name: "FeedbackRecords.ed_plan", key: "plan", label: "plan" }],
  };

  beforeEach(() => {
    vi.mocked(listV3DashboardFilterFields).mockResolvedValue(successResponse(FIELDS, { requestId: "req" }));
  });

  test("lists the dashboard's embedded-data fields from the filter-fields operation, with the caller's context", async () => {
    const result = await call("list_dashboard_filter_fields", { dashboardId: DASHBOARD_ID }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: FIELDS });
    expect(listV3DashboardFilterFields).toHaveBeenCalledWith({
      dashboardId: DASHBOARD_ID,
      requestId: "req_tool",
      instance: "/api/mcp",
      authentication: expect.objectContaining({ apiKeyId: "key_1" }),
    });
  });

  test("a Dashboard viewer lists them under dashboards:read alone, since it cannot call list_chart_fields", async () => {
    const result = await call(
      "list_dashboard_filter_fields",
      { dashboardId: DASHBOARD_ID },
      ["dashboards:read"],
      true
    );

    expect(result.isError).toBeFalsy();
    expect(listV3DashboardFilterFields).toHaveBeenCalledTimes(1);
  });

  test("anyone else also needs feedbackRecords:read, as list_chart_fields does for the same keys", async () => {
    const result = await call("list_dashboard_filter_fields", { dashboardId: DASHBOARD_ID }, [
      "dashboards:read",
    ]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { status: 403 } });
    expect(listV3DashboardFilterFields).not.toHaveBeenCalled();
  });

  test("is refused without dashboards:read, even to a Dashboard viewer", async () => {
    const result = await call(
      "list_dashboard_filter_fields",
      { dashboardId: DASHBOARD_ID },
      ["feedbackRecords:read"],
      true
    );

    expect(result.isError).toBe(true);
    expect(listV3DashboardFilterFields).not.toHaveBeenCalled();
  });

  test("is read-only and points agents at the tools that take its fields", () => {
    const tool = createToolServer().get("list_dashboard_filter_fields");
    expect(tool?.config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    const description = String(tool?.config.description);
    for (const name of ["set_dashboard_filters", "get_chart_data", "list_dashboard_filter_values"]) {
      expect(description).toContain(name);
    }
  });
});
