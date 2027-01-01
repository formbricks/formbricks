import {
  CHART_ID,
  DASHBOARD_ID,
  DASHBOARD_WRITE_SCOPES,
  DATASET_ID,
  WIDGET_ID,
  WORKSPACE_ID,
  call,
  createToolServer,
} from "./__mocks__/dashboards-setup";
import { describe, expect, test, vi } from "vitest";
import { getV3ChartData, previewV3Chart } from "@/app/api/v3/charts/lib/data-operations";
import { getV3ChartFieldCatalog, listV3ChartFieldValues } from "@/app/api/v3/charts/lib/field-operations";
import { createV3Chart, getV3Chart, listV3Charts, updateV3Chart } from "@/app/api/v3/charts/lib/operations";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import {
  createV3Dashboard,
  duplicateV3Dashboard,
  getV3Dashboard,
  listV3Dashboards,
  renameV3Dashboard,
  setV3DashboardFilters,
  updateV3DashboardLayout,
} from "@/app/api/v3/dashboards/lib/operations";
import { addV3DashboardWidget, updateV3DashboardWidget } from "@/app/api/v3/dashboards/lib/widget-operations";
import { successListResponse, successResponse } from "@/app/api/v3/lib/response";

describe("chart and dashboard MCP tools", () => {
  test("list_chart_fields answers from the field catalog operation with the caller's context", async () => {
    const result = await call("list_chart_fields", { workspaceId: WORKSPACE_ID, datasetId: DATASET_ID }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);

    expect(result.isError).toBeUndefined();
    expect(getV3ChartFieldCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        datasetId: DATASET_ID,
        requestId: "req_tool",
        authentication: expect.objectContaining({ apiKeyId: "key_1" }),
      })
    );
  });

  test("list_chart_fields is refused without dashboards:read, before the operation runs", async () => {
    const result = await call("list_chart_fields", { workspaceId: WORKSPACE_ID, datasetId: DATASET_ID }, [
      "feedbackRecords:read",
    ]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { status: 403 } });
    expect(getV3ChartFieldCatalog).not.toHaveBeenCalled();
  });

  test("list_charts maps its arguments onto the v3 list query", async () => {
    await call(
      "list_charts",
      { workspaceId: WORKSPACE_ID, limit: 5, cursor: "abc", nameContains: "NPS", datasetId: DATASET_ID },
      ["dashboards:read", "feedbackRecords:read"]
    );

    expect(listV3Charts).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          workspaceId: WORKSPACE_ID,
          limit: 5,
          cursor: "abc",
          "filter[name][contains]": "NPS",
          "filter[datasetId][eq]": DATASET_ID,
        },
      })
    );
  });

  // D2: a chart definition is Charts data, so Charts: Read (dashboards:read) is its one bar.
  test("get_chart reads one chart on dashboards:read alone and is refused without it", async () => {
    await call("get_chart", { chartId: CHART_ID }, ["dashboards:read"]);
    expect(getV3Chart).toHaveBeenCalledWith(expect.objectContaining({ chartId: CHART_ID }));

    vi.mocked(getV3Chart).mockClear();
    const refused = await call("get_chart", { chartId: CHART_ID }, ["dashboards:write"]);
    expect(refused.isError).toBe(true);
    expect(getV3Chart).not.toHaveBeenCalled();
  });

  // ADR-0025: a Dashboard viewer's token is trimmed to `dashboards:read`. The field catalog needs
  // feedbackRecords:read too, so the scope gate refuses it first, as it does preview_chart.
  test.each([["list_chart_fields", { workspaceId: WORKSPACE_ID, datasetId: DATASET_ID }]] as const)(
    "%s needs feedbackRecords:read, so a viewer's dashboards:read token is refused",
    async (name, input) => {
      const result = await call(name, input, ["dashboards:read"], true);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { status: 403 } });
      expect(getV3ChartFieldCatalog).not.toHaveBeenCalled();
      expect(listV3Charts).not.toHaveBeenCalled();
      expect(getV3Chart).not.toHaveBeenCalled();
    }
  );

  test("list_charts lists chart definitions on dashboards:read alone (D2)", async () => {
    vi.mocked(listV3Charts).mockResolvedValue(
      successListResponse([], { limit: 20, nextCursor: null }, { requestId: "req" })
    );
    const result = await call("list_charts", { workspaceId: WORKSPACE_ID }, ["dashboards:read"]);
    expect(result.isError).toBeFalsy();
    expect(listV3Charts).toHaveBeenCalledTimes(1);
  });

  test("preview_chart needs feedbackRecords:read on top of dashboards:read, because it returns data", async () => {
    const input = {
      workspaceId: WORKSPACE_ID,
      datasetId: DATASET_ID,
      type: "bar",
      query: { measures: ["FeedbackRecords.count"] },
      dateRange: "last 7 days",
    };

    const refused = await call("preview_chart", input, ["dashboards:read"]);
    expect(refused.isError).toBe(true);
    expect(previewV3Chart).not.toHaveBeenCalled();

    await call("preview_chart", input, ["dashboards:read", "feedbackRecords:read"]);
    expect(previewV3Chart).toHaveBeenCalledWith(expect.objectContaining({ body: input }));
  });

  test("create_chart and update_chart need dashboards:write and reach the operations with an audit log", async () => {
    const chart = {
      workspaceId: WORKSPACE_ID,
      datasetId: DATASET_ID,
      name: "NPS",
      type: "bar",
      query: { measures: ["FeedbackRecords.npsScore"] },
    };

    expect((await call("create_chart", chart, ["dashboards:read"])).isError).toBe(true);
    expect(createV3Chart).not.toHaveBeenCalled();

    await call("create_chart", chart, ["dashboards:write"]);
    expect(createV3Chart).toHaveBeenCalledWith(
      expect.objectContaining({ body: chart, instance: "/api/mcp", requestId: "req_tool" })
    );

    await call("update_chart", { chartId: CHART_ID, name: "Renamed" }, ["dashboards:write"]);
    expect(updateV3Chart).toHaveBeenCalledWith(
      expect.objectContaining({ chartId: CHART_ID, body: { name: "Renamed" } })
    );
  });

  test("update_chart warns that an edit shows on every dashboard holding the chart", () => {
    const description = String(createToolServer().get("update_chart")?.config.description);
    expect(description).toMatch(/every one of them/);
  });

  test("the free-form value lookup needs feedbackRecords:read on top of dashboards:read", async () => {
    vi.mocked(listV3ChartFieldValues).mockResolvedValue(successResponse([], { requestId: "req" }));
    const input = { workspaceId: WORKSPACE_ID, datasetId: DATASET_ID, field: "FeedbackRecords.sourceName" };

    expect((await call("list_chart_field_values", input, ["dashboards:read"])).isError).toBe(true);
    expect(listV3ChartFieldValues).not.toHaveBeenCalled();

    await call("list_chart_field_values", input, ["dashboards:read", "feedbackRecords:read"]);
    expect(listV3ChartFieldValues).toHaveBeenCalledWith(
      expect.objectContaining({
        field: "FeedbackRecords.sourceName",
        query: { workspaceId: WORKSPACE_ID, datasetId: DATASET_ID },
      })
    );
  });

  test("get_chart_data without a dashboardId reads the chart as before and still needs feedbackRecords:read (S1)", async () => {
    vi.mocked(getV3ChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));

    const refused = await call("get_chart_data", { chartId: CHART_ID }, ["dashboards:read"]);
    expect(refused.isError).toBe(true);
    expect(getV3ChartData).not.toHaveBeenCalled();

    const result = await call("get_chart_data", { chartId: CHART_ID, dateRange: "last_7_days" }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);
    expect(result.isError).toBeFalsy();
    expect(getV3ChartData).toHaveBeenCalledWith(
      expect.objectContaining({ chartId: CHART_ID, query: { dateRange: "last_7_days" } })
    );
    expect(getV3DashboardChartData).not.toHaveBeenCalled();
  });

  test("get_chart_data pages and sorts a Response table, on its own and through a dashboard (ENG-8564)", async () => {
    vi.mocked(getV3ChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(getV3DashboardChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));
    const paging = { sort: { columnId: "nps", direction: "asc" }, cursor: "abc" };
    const query = { sortColumn: "nps", sortDirection: "asc", cursor: "abc" };

    await call("get_chart_data", { chartId: CHART_ID, ...paging }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);
    expect(getV3ChartData).toHaveBeenCalledWith(expect.objectContaining({ query }));

    await call("get_chart_data", { dashboardId: DASHBOARD_ID, chartId: CHART_ID, ...paging }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);
    expect(getV3DashboardChartData).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining(query) })
    );
  });

  test("get_chart_data through a dashboard still needs feedbackRecords:read from anyone but a Dashboard viewer (S1)", async () => {
    vi.mocked(getV3DashboardChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));

    const refused = await call("get_chart_data", { dashboardId: DASHBOARD_ID, chartId: CHART_ID }, [
      "dashboards:read",
    ]);
    expect(refused.isError).toBe(true);
    expect(getV3DashboardChartData).not.toHaveBeenCalled();

    const allowed = await call("get_chart_data", { dashboardId: DASHBOARD_ID, chartId: CHART_ID }, [
      "dashboards:read",
      "feedbackRecords:read",
    ]);
    expect(allowed.isError).toBeFalsy();
    expect(getV3DashboardChartData).toHaveBeenCalledTimes(1);
  });

  test("get_chart_data reads a saved chart through its dashboard under dashboards:read alone for a Dashboard viewer (ADR-0025)", async () => {
    vi.mocked(getV3DashboardChartData).mockResolvedValue(successResponse({}, { requestId: "req" }));

    const result = await call(
      "get_chart_data",
      {
        dashboardId: DASHBOARD_ID,
        chartId: CHART_ID,
        dateRange: { from: "2026-01-01", to: "2026-01-31" },
        filters: [{ field: "FeedbackRecords.sourceName", operator: "equals", values: ["Web"] }],
      },
      ["dashboards:read"],
      true
    );

    expect(result.isError).toBeFalsy();
    expect(getV3DashboardChartData).toHaveBeenCalledWith(
      expect.objectContaining({
        dashboardId: DASHBOARD_ID,
        chartId: CHART_ID,
        query: {
          from: "2026-01-01",
          to: "2026-01-31",
          rules: { f1: "equals:FeedbackRecords.sourceName" },
          picks: { f1: ["Web"] },
        },
      })
    );
  });

  test("get_chart_data refuses a viewer without a dashboardId (S1), naming the role, not a reconnect", async () => {
    const result = await call("get_chart_data", { chartId: CHART_ID }, ["dashboards:read"], true);
    expect(result.isError).toBe(true);
    expect(getV3ChartData).not.toHaveBeenCalled();
    const detail = JSON.stringify(result.structuredContent);
    expect(detail).toContain("Dashboard viewer role");
    expect(detail).toContain("dashboardId");
    expect(detail).not.toContain("reconnect the client and give it");
  });

  // The dashboardId hint is for the tools a viewer reads through a dashboard; any other refusal names the
  // role alone, since nothing the client could pass would help.
  test("refuses a viewer a tool outside a dashboard read naming the role, with no dashboardId hint", async () => {
    const result = await call(
      "create_dashboard",
      { workspaceId: WORKSPACE_ID, name: "Mine" },
      ["dashboards:read"],
      true
    );
    expect(result.isError).toBe(true);
    const detail = JSON.stringify(result.structuredContent);
    expect(detail).toContain("Dashboard viewer role");
    expect(detail).not.toContain("dashboardId");
    expect(detail).not.toContain("reconnect the client and give it");
  });

  test("list_dashboards maps its filters and get_dashboard reads one, both under dashboards:read", async () => {
    vi.mocked(listV3Dashboards).mockResolvedValue(successResponse([], { requestId: "req" }));
    vi.mocked(getV3Dashboard).mockResolvedValue(successResponse({}, { requestId: "req" }));

    await call(
      "list_dashboards",
      { workspaceId: WORKSPACE_ID, limit: 20, chartId: CHART_ID, nameContains: "Event" },
      ["dashboards:read"]
    );
    expect(listV3Dashboards).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          workspaceId: WORKSPACE_ID,
          limit: 20,
          cursor: undefined,
          "filter[name][contains]": "Event",
          "filter[chartId][eq]": CHART_ID,
        },
      })
    );

    await call("get_dashboard", { dashboardId: "cldb000000000000000000001" }, ["dashboards:read"]);
    expect(getV3Dashboard).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: "cldb000000000000000000001" })
    );
  });

  test("create_dashboard, update_dashboard and duplicate_dashboard need dashboards:write", async () => {
    for (const operation of [createV3Dashboard, renameV3Dashboard, duplicateV3Dashboard]) {
      vi.mocked(operation).mockResolvedValue(successResponse({}, { requestId: "req" }));
    }
    const writes = [
      ["create_dashboard", { workspaceId: WORKSPACE_ID, name: "Matchday" }],
      ["update_dashboard", { dashboardId: DASHBOARD_ID, name: "Matchday 2" }],
      ["duplicate_dashboard", { dashboardId: DASHBOARD_ID }],
    ] as const;

    for (const [name, input] of writes) {
      expect((await call(name, input, ["dashboards:read"])).isError).toBe(true);
    }
    expect(createV3Dashboard).not.toHaveBeenCalled();
    expect(renameV3Dashboard).not.toHaveBeenCalled();
    expect(duplicateV3Dashboard).not.toHaveBeenCalled();

    for (const [name, input] of writes) await call(name, input, DASHBOARD_WRITE_SCOPES);
    expect(createV3Dashboard).toHaveBeenCalledWith(
      expect.objectContaining({ body: { workspaceId: WORKSPACE_ID, name: "Matchday" }, instance: "/api/mcp" })
    );
    expect(renameV3Dashboard).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, body: { name: "Matchday 2" } })
    );
    expect(duplicateV3Dashboard).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, body: {} })
    );
  });

  // Their answers carry each widget's whole chart: Dashboards: Write alone must not read chart definitions
  // that get_dashboard withholds without Charts: Read.
  test("dashboard and widget writes that answer with charts are refused on dashboards:write alone", async () => {
    const writes = [
      ["update_dashboard", { dashboardId: DASHBOARD_ID, name: "Matchday 2" }],
      ["duplicate_dashboard", { dashboardId: DASHBOARD_ID }],
      ["add_chart_to_dashboard", { dashboardId: DASHBOARD_ID, chartId: CHART_ID }],
      ["update_widget", { dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID, chartId: CHART_ID }],
      [
        "update_dashboard_layout",
        { dashboardId: DASHBOARD_ID, expectedUpdatedAt: "2026-01-01T00:00:00.000Z", widgets: [] },
      ],
      [
        "set_dashboard_filters",
        { dashboardId: DASHBOARD_ID, expectedUpdatedAt: "2026-01-01T00:00:00.000Z", filters: [] },
      ],
    ] as const;

    for (const [name, input] of writes) {
      const refused = await call(name, input, ["dashboards:write"]);
      expect(refused.isError, name).toBe(true);
      expect(JSON.stringify(refused), name).toContain("dashboards:read");
    }
    expect(renameV3Dashboard).not.toHaveBeenCalled();
    expect(duplicateV3Dashboard).not.toHaveBeenCalled();
    expect(addV3DashboardWidget).not.toHaveBeenCalled();
    expect(updateV3DashboardWidget).not.toHaveBeenCalled();
    expect(updateV3DashboardLayout).not.toHaveBeenCalled();
    expect(setV3DashboardFilters).not.toHaveBeenCalled();
  });

  test("duplicate_dashboard warns the copy shares its charts, and no tool deletes anything", () => {
    const tools = createToolServer();
    expect(String(tools.get("duplicate_dashboard")?.config.description)).toMatch(
      /shares the original's charts/
    );
    // A page can be deleted — its widgets go, every chart stays, as remove_chart_from_dashboard — but no tool
    // deletes a chart or a dashboard.
    expect([...tools.keys()].filter((name) => /delete/.test(name))).toEqual(["delete_dashboard_page"]);
    expect(String(tools.get("delete_dashboard_page")?.config.description)).toMatch(
      /charts themselves are kept/
    );
  });
});
