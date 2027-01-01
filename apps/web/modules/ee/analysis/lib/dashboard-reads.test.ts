import { afterEach, describe, expect, test, vi } from "vitest";
import { MAX_DASHBOARD_FILTERS } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getDashboard, getDashboardChartData, listDashboardFilterValues } from "./dashboard-reads";

const stubRead = (data: unknown) => {
  const fetchMock = vi.fn((_url: string) => Promise.resolve(Response.json({ data })));
  vi.stubGlobal("fetch", fetchMock);
  return () => new URL(fetchMock.mock.calls[0][0], "https://example.test");
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dashboard reads", () => {
  const field = { dashboardId: "d", field: "FeedbackRecords.sourceName", operator: "equals" } as const;

  test("loads a Member's filter options without a View as parameter", async () => {
    const page = { values: [{ value: "Web" }], hasMore: true };
    const request = stubRead(page);

    await expect(listDashboardFilterValues({ ...field, viewAs: null })).resolves.toEqual(page);

    const url = request();
    expect(url.pathname).toBe("/api/v3/dashboards/d/filters/f1/values");
    expect([...url.searchParams]).toEqual([["filter[f1]", "equals:FeedbackRecords.sourceName"]]);
  });

  test("keeps the selected viewer and existing picks when searching a filter's options", async () => {
    const request = stubRead({ values: [], hasMore: false });

    await listDashboardFilterValues({
      ...field,
      viewAs: "selected",
      dateRange: "last_7_days",
      filters: [{ field: "FeedbackRecords.metadataDevice", operator: "equals", values: ["Web", "App"] }],
      search: "a&viewAs=other",
    });

    const { searchParams } = request();
    expect(searchParams.getAll("viewAs")).toEqual(["selected"]);
    expect(searchParams.get("search")).toBe("a&viewAs=other");
    expect(searchParams.get("dateRange")).toBe("last_7_days");
    expect(searchParams.get("filter[f1]")).toBe("equals:FeedbackRecords.sourceName");
    expect(searchParams.get("filter[f2]")).toBe("equals:FeedbackRecords.metadataDevice");
    expect(searchParams.getAll("picks[f2]")).toEqual(["Web", "App"]);
  });

  test("counts the listed filter towards the limit of a read, so a full filter bar still lists values", async () => {
    const request = stubRead({ values: [], hasMore: false });
    const filters = Array.from({ length: MAX_DASHBOARD_FILTERS }, (_, index) => ({
      field: "FeedbackRecords.metadataDevice",
      operator: "equals" as const,
      values: [`v${index}`],
    }));

    await listDashboardFilterValues({ ...field, filters });

    const rules = [...request().searchParams.keys()].filter((key) => key.startsWith("filter["));
    expect(rules).toHaveLength(MAX_DASHBOARD_FILTERS);
  });

  test("keeps View as on a date-scoped chart read without any filter picks", async () => {
    const request = stubRead({
      rows: [],
      query: { measures: ["FeedbackRecords.count"] },
      unfilterableFilters: [],
    });

    await getDashboardChartData({
      dashboardId: "d",
      chartId: "c",
      viewAs: "selected",
      dateRange: "last_7_days",
    });

    const url = request();
    expect(url.pathname).toBe("/api/v3/dashboards/d/charts/c/data");
    expect(url.searchParams.get("dateRange")).toBe("last_7_days");
    expect(url.searchParams.get("viewAs")).toBe("selected");
  });

  test("rejects an unknown widget kind instead of giving the editor a partial dashboard", async () => {
    stubRead({
      id: "d",
      widgets: [
        { id: "intro", kind: "text" },
        { id: "future", kind: "unknown" },
      ],
    });

    await expect(getDashboard("d")).rejects.toThrow("Unhandled dashboard widget kind");
  });

  test("keeps the viewer's layout blocks when a chart is missing from the dashboard response", async () => {
    const text = { headline: "Overview", description: "Recent responses" };
    const image = { fileUrl: null, fit: "fit", position: "center", alt: "Banner" };
    stubRead({
      id: "d",
      widgets: [
        { id: "intro", kind: "text", content: text },
        { id: "missing", kind: "chart", chartId: "c", chart: null },
        { id: "banner", kind: "image", content: image },
      ],
    });

    const dashboard = await getDashboard("d", undefined, "selected");

    expect(dashboard.widgets).toMatchObject([
      { id: "intro", kind: "text", content: text },
      { id: "banner", kind: "image", content: image },
    ]);
  });
});
