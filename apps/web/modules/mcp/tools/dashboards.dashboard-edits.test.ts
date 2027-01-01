import {
  CHART_ID,
  DASHBOARD_ID,
  DASHBOARD_WRITE_SCOPES,
  WIDGET_ID,
  WORKSPACE_ID,
  call,
  createToolServer,
} from "./__mocks__/dashboards-setup";
import { describe, expect, test, vi } from "vitest";
import { duplicateV3Chart } from "@/app/api/v3/charts/lib/duplicate-operations";
import { listV3Charts } from "@/app/api/v3/charts/lib/operations";
import {
  listV3Dashboards,
  setV3DashboardFilters,
  updateV3DashboardLayout,
} from "@/app/api/v3/dashboards/lib/operations";
import {
  createV3DashboardPage,
  deleteV3DashboardPage,
  updateV3DashboardPage,
} from "@/app/api/v3/dashboards/lib/page-operations";
import { MAX_WIDGETS_PER_WRITE } from "@/app/api/v3/dashboards/lib/schemas";
import {
  addV3DashboardWidget,
  removeV3DashboardWidget,
  updateV3DashboardWidget,
} from "@/app/api/v3/dashboards/lib/widget-operations";
import { successListResponse, successResponse } from "@/app/api/v3/lib/response";
import { MAX_DASHBOARD_FILTERS } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";

describe("chart and dashboard MCP tools", () => {
  test("the widget tools need dashboards:write and map their arguments onto the operations", async () => {
    vi.mocked(addV3DashboardWidget).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(updateV3DashboardWidget).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(removeV3DashboardWidget).mockResolvedValue(new Response(null, { status: 204 }));
    const layout = { x: 0, y: 0, w: 6, h: 4 };
    const writes = [
      ["add_chart_to_dashboard", { dashboardId: DASHBOARD_ID, chartId: CHART_ID, layout }],
      ["update_widget", { dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID, chartId: CHART_ID }],
      ["remove_chart_from_dashboard", { dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID }],
    ] as const;

    for (const [name, input] of writes) {
      expect((await call(name, input, ["dashboards:read"])).isError).toBe(true);
    }
    expect(addV3DashboardWidget).not.toHaveBeenCalled();

    const results = [];
    for (const [name, input] of writes) results.push(await call(name, input, DASHBOARD_WRITE_SCOPES));
    expect(results.map((result) => result.isError)).toEqual([undefined, undefined, undefined]);
    expect(addV3DashboardWidget).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, body: { chartId: CHART_ID, layout } })
    );
    expect(updateV3DashboardWidget).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID, body: { chartId: CHART_ID } })
    );
    expect(removeV3DashboardWidget).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID })
    );
  });

  test("the page and block tools need dashboards:write and map their arguments onto the operations", async () => {
    const PAGE_ID = "clpg000000000000000000001";
    vi.mocked(addV3DashboardWidget).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(createV3DashboardPage).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(updateV3DashboardPage).mockResolvedValue(successResponse({}, { requestId: "req" }));
    vi.mocked(deleteV3DashboardPage).mockResolvedValue(new Response(null, { status: 204 }));
    const writes = [
      ["create_dashboard_page", { dashboardId: DASHBOARD_ID, name: "Sales" }],
      ["update_dashboard_page", { dashboardId: DASHBOARD_ID, pageId: PAGE_ID, name: "Sales EMEA" }],
      ["delete_dashboard_page", { dashboardId: DASHBOARD_ID, pageId: PAGE_ID }],
      [
        "add_dashboard_block",
        {
          dashboardId: DASHBOARD_ID,
          pageId: PAGE_ID,
          kind: "text",
          text: { headline: "Q3", description: "" },
        },
      ],
      ["add_dashboard_block", { dashboardId: DASHBOARD_ID, kind: "image", image: { alt: "Logo" } }],
    ] as const;

    for (const [name, input] of writes) {
      expect((await call(name, input, ["dashboards:read"])).isError).toBe(true);
    }
    expect(createV3DashboardPage).not.toHaveBeenCalled();

    for (const [name, input] of writes) {
      expect((await call(name, input, ["dashboards:write"])).isError, name).toBeUndefined();
    }
    expect(createV3DashboardPage).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, body: { name: "Sales" } })
    );
    expect(updateV3DashboardPage).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, pageId: PAGE_ID, body: { name: "Sales EMEA" } })
    );
    expect(deleteV3DashboardPage).toHaveBeenCalledWith(
      expect.objectContaining({ dashboardId: DASHBOARD_ID, pageId: PAGE_ID })
    );
    expect(addV3DashboardWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { pageId: PAGE_ID, kind: "text", content: { headline: "Q3", description: "" } },
      })
    );
    // An agent can add an empty image block and set how it shows, never point it at a file.
    expect(addV3DashboardWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { kind: "image", content: { fileUrl: null, fit: "fit", position: "center", alt: "Logo" } },
      })
    );
  });

  test("MCP can read a page's team limit but never change it", () => {
    const tools = createToolServer();
    const accepts = (name: string, input: unknown) => {
      const schema = tools.get(name)?.config.inputSchema as
        | { safeParse: (value: unknown) => { success: boolean } }
        | undefined;
      return schema?.safeParse(input).success ?? false;
    };
    const PAGE_ID = "clpg000000000000000000001";
    expect(accepts("update_dashboard_page", { dashboardId: DASHBOARD_ID, pageId: PAGE_ID, name: "A" })).toBe(
      true
    );
    expect(
      accepts("update_dashboard_page", { dashboardId: DASHBOARD_ID, pageId: PAGE_ID, name: "A", teamIds: [] })
    ).toBe(false);
    expect(accepts("create_dashboard_page", { dashboardId: DASHBOARD_ID, name: "A", teamIds: [] })).toBe(
      false
    );
    expect(
      accepts("add_dashboard_block", {
        dashboardId: DASHBOARD_ID,
        kind: "image",
        image: { fileUrl: "/storage/x/private/dashboards/y/z.png" },
      })
    ).toBe(false);
  });

  test("remove_chart_from_dashboard says the chart is kept", () => {
    const description = String(createToolServer().get("remove_chart_from_dashboard")?.config.description);
    expect(description).toMatch(/chart itself is kept/);
  });

  test("update_dashboard_layout needs dashboards:write and passes the precondition through", async () => {
    vi.mocked(updateV3DashboardLayout).mockResolvedValue(successResponse({}, { requestId: "req" }));
    const input = {
      dashboardId: DASHBOARD_ID,
      expectedUpdatedAt: "2026-10-22T10:00:00.000Z",
      widgets: [{ widgetId: WIDGET_ID, layout: { x: 0, y: 0, w: 12, h: 4 } }],
    };

    expect((await call("update_dashboard_layout", input, ["dashboards:read"])).isError).toBe(true);
    expect(updateV3DashboardLayout).not.toHaveBeenCalled();

    await call("update_dashboard_layout", input, DASHBOARD_WRITE_SCOPES);
    expect(updateV3DashboardLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        dashboardId: DASHBOARD_ID,
        body: { expectedUpdatedAt: input.expectedUpdatedAt, widgets: input.widgets },
      })
    );
  });

  test("set_dashboard_filters needs dashboards:write, keeps sent ids and gives new filters one", async () => {
    vi.mocked(setV3DashboardFilters).mockResolvedValue(successResponse({}, { requestId: "req" }));
    const kept = {
      id: "clfi000000000000000000001",
      field: "FeedbackRecords.sourceName",
      operator: "equals" as const,
      label: "Source",
      values: ["Web"],
    };
    const added = {
      field: "FeedbackRecords.ed_plan_64879f7d",
      operator: "equals" as const,
      label: "Plan",
      values: ["Pro"],
    };
    const input = {
      dashboardId: DASHBOARD_ID,
      expectedUpdatedAt: "2026-10-22T10:00:00.000Z",
      filters: [kept, added],
    };

    expect((await call("set_dashboard_filters", input, ["dashboards:read"])).isError).toBe(true);
    expect(setV3DashboardFilters).not.toHaveBeenCalled();

    await call("set_dashboard_filters", input, DASHBOARD_WRITE_SCOPES);
    const { body } = vi.mocked(setV3DashboardFilters).mock.calls[0][0];
    expect(body.expectedUpdatedAt).toBe(input.expectedUpdatedAt);
    expect(body.filters?.[0]).toEqual(kept);
    expect(body.filters?.[1]).toEqual({ ...added, id: expect.stringMatching(/^[a-z][a-z0-9]{23}$/) });
    expect(vi.mocked(setV3DashboardFilters).mock.calls[0][0].dashboardId).toBe(DASHBOARD_ID);
  });

  test("set_dashboard_filters removes every locked filter with an empty list", async () => {
    vi.mocked(setV3DashboardFilters).mockResolvedValue(successResponse({}, { requestId: "req" }));
    await call(
      "set_dashboard_filters",
      { dashboardId: DASHBOARD_ID, expectedUpdatedAt: "2026-10-22T10:00:00.000Z", filters: [] },
      DASHBOARD_WRITE_SCOPES
    );
    expect(setV3DashboardFilters).toHaveBeenCalledWith(
      expect.objectContaining({ body: { expectedUpdatedAt: "2026-10-22T10:00:00.000Z", filters: [] } })
    );
  });

  test("set_dashboard_filters sets Open filters on their own, and needs at least one list (ENG-8563)", async () => {
    vi.mocked(setV3DashboardFilters).mockResolvedValue(successResponse({}, { requestId: "req" }));
    const open = { field: "FeedbackRecords.sourceName", operator: "equals", label: "Source", values: [] };
    const base = { dashboardId: DASHBOARD_ID, expectedUpdatedAt: "2026-10-22T10:00:00.000Z" };

    await call("set_dashboard_filters", { ...base, openFilters: [open] }, DASHBOARD_WRITE_SCOPES);
    const { body } = vi.mocked(setV3DashboardFilters).mock.calls[0][0];
    expect(body.filters).toBeUndefined();
    expect(body.openFilters).toEqual([{ ...open, id: expect.stringMatching(/^[a-z][a-z0-9]{23}$/) }]);

    const { inputSchema } = createToolServer().get("set_dashboard_filters")!.config;
    const accepts = (input: unknown) =>
      (inputSchema as { safeParse: (value: unknown) => { success: boolean } }).safeParse(input).success;
    expect(accepts({ ...base, openFilters: [open] })).toBe(true);
    expect(accepts(base)).toBe(false);
    expect(accepts({ ...base, openFilters: [{ ...open, operator: "set" }] })).toBe(false);
    expect(accepts({ ...base, filters: [open] })).toBe(false);
  });

  test("duplicate_chart needs dashboards:write and can place the copy in the same call", async () => {
    vi.mocked(duplicateV3Chart).mockResolvedValue(successResponse({}, { requestId: "req" }));
    const input = { chartId: CHART_ID, dashboardId: DASHBOARD_ID, layout: { x: 0, y: 4, w: 6, h: 4 } };

    expect((await call("duplicate_chart", input, ["dashboards:read"])).isError).toBe(true);
    expect(duplicateV3Chart).not.toHaveBeenCalled();

    await call("duplicate_chart", input, ["dashboards:write"]);
    expect(duplicateV3Chart).toHaveBeenCalledWith(
      expect.objectContaining({
        chartId: CHART_ID,
        body: { dashboardId: DASHBOARD_ID, layout: input.layout },
      })
    );
  });

  test("write inputs carry the REST body's checks, which the SDK runs before the handler", () => {
    // The SDK validates arguments against the registered schema instance (Standard Schema), refinements
    // included, so these are the requests an agent gets refused before any operation runs.
    const tools = createToolServer();
    const accepts = (name: string, input: unknown) =>
      (
        tools.get(name)!.config.inputSchema as { safeParse: (value: unknown) => { success: boolean } }
      ).safeParse(input).success;
    const layout = { x: 0, y: 0, w: 6, h: 4 };
    const widgets = (ids: string[]) => ids.map((widgetId) => ({ widgetId, layout }));
    const expectedUpdatedAt = "2026-10-22T10:00:00.000Z";

    expect(accepts("update_widget", { dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID })).toBe(false);
    expect(accepts("update_widget", { dashboardId: DASHBOARD_ID, widgetId: WIDGET_ID, layout })).toBe(true);

    expect(accepts("duplicate_chart", { chartId: CHART_ID, layout })).toBe(false);
    expect(accepts("duplicate_chart", { chartId: CHART_ID, dashboardId: DASHBOARD_ID, layout })).toBe(true);

    const layoutInput = (ids: string[]) => ({
      dashboardId: DASHBOARD_ID,
      expectedUpdatedAt,
      widgets: widgets(ids),
    });
    expect(accepts("update_dashboard_layout", layoutInput([WIDGET_ID, WIDGET_ID]))).toBe(false);
    // Distinct ids, so the bound is the only thing refusing the list.
    const distinctIds = (count: number) =>
      Array.from({ length: count }, (_, index) => `clwg${String(index).padStart(21, "0")}`);
    expect(accepts("update_dashboard_layout", layoutInput(distinctIds(MAX_WIDGETS_PER_WRITE + 1)))).toBe(
      false
    );
    expect(accepts("update_dashboard_layout", layoutInput(distinctIds(MAX_WIDGETS_PER_WRITE)))).toBe(true);

    // The locked filters carry the PUT body's checks: a field outside the catalog, an operator the field
    // does not allow, a repeated id, more than MAX_DASHBOARD_FILTERS. New filters (no id) never clash.
    const filter = {
      field: "FeedbackRecords.sourceName",
      operator: "equals",
      label: "Source",
      values: ["Web"],
    };
    const filtersInput = (filters: unknown[]) => ({ dashboardId: DASHBOARD_ID, expectedUpdatedAt, filters });
    expect(accepts("set_dashboard_filters", filtersInput([filter, filter]))).toBe(true);
    expect(
      accepts("set_dashboard_filters", filtersInput([{ ...filter, field: "FeedbackRecords.count" }]))
    ).toBe(false);
    expect(accepts("set_dashboard_filters", filtersInput([{ ...filter, operator: "gt" }]))).toBe(false);
    const id = "clfi000000000000000000001";
    expect(
      accepts(
        "set_dashboard_filters",
        filtersInput([
          { ...filter, id },
          { ...filter, id },
        ])
      )
    ).toBe(false);
    expect(
      accepts(
        "set_dashboard_filters",
        filtersInput(Array.from({ length: MAX_DASHBOARD_FILTERS + 1 }, () => filter))
      )
    ).toBe(false);
    expect(accepts("set_dashboard_filters", { ...filtersInput([]), workspaceId: WORKSPACE_ID })).toBe(false);
  });

  test("marks the tools that overwrite or remove something destructive, as the other update tools are", () => {
    const tools = createToolServer();
    const destructive = [...tools]
      .filter(([, tool]) => (tool.config.annotations as { destructiveHint?: boolean }).destructiveHint)
      .map(([name]) => name)
      .sort();

    expect(destructive).toEqual(
      [
        "delete_dashboard_page",
        "remove_chart_from_dashboard",
        "set_dashboard_filters",
        "update_chart",
        "update_dashboard",
        "update_dashboard_layout",
        "update_dashboard_page",
        "update_widget",
      ].sort()
    );
  });

  test("list_charts and list_dashboards answer what their own output schema accepts", async () => {
    // The list operations answer v3's cursor envelope ({ limit, nextCursor }, no totals). The SDK
    // validates structured content against `outputSchema`, so a schema that wants more fails every call.
    const page = () => successListResponse([], { limit: 5, nextCursor: null }, { requestId: "req" });
    vi.mocked(listV3Charts).mockResolvedValue(page());
    vi.mocked(listV3Dashboards).mockResolvedValue(page());
    const tools = createToolServer();

    for (const [name, input] of [
      ["list_charts", { workspaceId: WORKSPACE_ID, limit: 5 }],
      ["list_dashboards", { workspaceId: WORKSPACE_ID, limit: 5 }],
    ] as const) {
      const result = await call(name, input, ["dashboards:read", "feedbackRecords:read"]);
      const outputSchema = tools.get(name)?.config.outputSchema as {
        safeParse: (value: unknown) => { success: boolean };
      };
      expect(result.isError).toBeUndefined();
      expect(outputSchema.safeParse(result.structuredContent).success).toBe(true);
    }
  });
});
