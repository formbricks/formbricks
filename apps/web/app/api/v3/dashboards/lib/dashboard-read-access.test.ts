import { describe, expect, test, vi } from "vitest";
import {
  type TDashboardsAccessContext,
  refuseUnlessFeedbackDatasetAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { cache } from "@/lib/cache";
import {
  canReadDashboard,
  filterReadableDashboardIdsInWorkspace,
  filterReadablePageIds,
} from "@/modules/ee/dashboard-access/lib/spicedb-access";
import {
  createViewerDashboardListScope,
  getReadablePageIds,
  getReadablePageIdsCached,
  keepChartsOfReadableDatasets,
  limitEmbeddedChartDashboards,
  refuseUnlessDashboardOpenable,
} from "./dashboard-read-access";
import { listDashboardPageScopeRows } from "./service";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/ee/dashboard-access/lib/spicedb-access", () => ({
  canReadDashboard: vi.fn(),
  filterReadableDashboardIdsInWorkspace: vi.fn(),
  filterReadablePageIds: vi.fn(),
}));
vi.mock("@/app/api/v3/lib/dashboards-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/api/v3/lib/dashboards-access")>()),
  refuseUnlessFeedbackDatasetAccess: vi.fn(),
}));
vi.mock("./service", () => ({ listDashboardPageScopeRows: vi.fn() }));
vi.mock("node:crypto", async (importOriginal) => await importOriginal());
vi.mock("@/lib/cache", () => ({ cache: { get: vi.fn(), set: vi.fn() } }));

const member: TDashboardsAccessContext = {
  workspaceId: "ws_1",
  organizationId: "org_1",
  environmentId: "env_1",
} as TDashboardsAccessContext;
const viewer: TDashboardsAccessContext = { ...member, asDashboardViewer: true, readerUserId: "user_1" };
const viewerWithoutSubject: TDashboardsAccessContext = { ...member, asDashboardViewer: true };
const context = { authentication: null, requestId: "req_1", instance: "/api/v3/x" };
const dashboard = { id: "d1", updatedAt: new Date("2026-11-01T00:00:00.000Z") };

describe("refuseUnlessDashboardOpenable", () => {
  test("asks nothing of a caller who is not a Dashboard Viewer", async () => {
    expect(await refuseUnlessDashboardOpenable(member, "d1", context)).toBeNull();
    expect(canReadDashboard).not.toHaveBeenCalled();
  });

  test("lets a viewer through when SpiceDB allows the dashboard", async () => {
    vi.mocked(canReadDashboard).mockResolvedValue(true);
    expect(await refuseUnlessDashboardOpenable(viewer, "d1", context)).toBeNull();
    expect(canReadDashboard).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "d1");
  });

  test("answers 403 when SpiceDB refuses, or there is no subject to ask for", async () => {
    vi.mocked(canReadDashboard).mockResolvedValue(false);
    expect((await refuseUnlessDashboardOpenable(viewer, "d1", context))?.status).toBe(403);
    expect((await refuseUnlessDashboardOpenable(viewerWithoutSubject, "d1", context))?.status).toBe(403);
  });
});

describe("keepChartsOfReadableDatasets", () => {
  const chartOf = (feedbackDirectoryId: string) => ({ chart: { feedbackDirectoryId } });
  const row = { ...dashboard, widgets: [chartOf("open"), chartOf("hidden"), chartOf("open")] };

  test("keeps for a viewer only the charts whose dataset they may read, each dataset asked once", async () => {
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockImplementation((_auth, _access, datasetId) =>
      Promise.resolve(datasetId === "open" ? null : new Response(null, { status: 403 }))
    );
    expect((await keepChartsOfReadableDatasets(row, viewer, context)).widgets).toEqual([
      chartOf("open"),
      chartOf("open"),
    ]);
    expect(refuseUnlessFeedbackDatasetAccess).toHaveBeenCalledTimes(2);
  });

  test("asks nothing of anyone else", async () => {
    vi.mocked(refuseUnlessFeedbackDatasetAccess).mockClear();
    expect(await keepChartsOfReadableDatasets(row, member, context)).toBe(row);
    expect(refuseUnlessFeedbackDatasetAccess).not.toHaveBeenCalled();
  });
});

describe("getReadablePageIds", () => {
  test("reaches every page for a non-viewer", async () => {
    expect(await getReadablePageIds(member, ["p1", "p2"], null)).toEqual(new Set(["p1", "p2"]));
    expect(filterReadablePageIds).not.toHaveBeenCalled();
  });

  test("asks SpiceDB for a viewer, and reaches none without a subject", async () => {
    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1"]));
    expect(await getReadablePageIds(viewer, ["p1", "p2"], null)).toEqual(new Set(["p1"]));
    expect(await getReadablePageIds(viewerWithoutSubject, ["p1"], null)).toEqual(new Set());
  });
});

describe("getReadablePageIdsCached", () => {
  test("reaches every distinct page for a non-viewer", async () => {
    expect(await getReadablePageIdsCached(member, dashboard, ["p1", "p1", "p2"], context)).toEqual(
      new Set(["p1", "p2"])
    );
  });

  test("reaches none for a viewer without a subject", async () => {
    expect(await getReadablePageIdsCached(viewerWithoutSubject, dashboard, ["p1"], context)).toEqual(
      new Set()
    );
  });

  test("batches only uncached pages and retries a denied page until allowed", async () => {
    const store = new Map<string, unknown>();
    vi.mocked(cache.get).mockImplementation((key) =>
      Promise.resolve({ ok: true, data: store.get(key) ?? null })
    );
    vi.mocked(cache.set).mockImplementation((key, value) => {
      store.set(key, value);
      return Promise.resolve({ ok: true, data: undefined });
    });
    const subject = { type: "user", id: "user_1" };
    const read = (ids: string[]) =>
      getReadablePageIdsCached(viewer, dashboard, ids, {
        ...context,
        authentication: { user: { id: subject.id }, expires: "2099-01-01" },
      });

    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1"]));
    expect(await read(["p1", "p2", "p1"])).toEqual(new Set(["p1"]));
    expect(filterReadablePageIds).toHaveBeenCalledExactlyOnceWith(subject, ["p1", "p2"]);

    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p2", "p3"]));
    expect(await read(["p1", "p2", "p3"])).toEqual(new Set(["p1", "p2", "p3"]));
    expect(filterReadablePageIds).toHaveBeenNthCalledWith(2, subject, ["p2", "p3"]);

    expect(await read(["p3", "p2", "p1"])).toEqual(new Set(["p1", "p2", "p3"]));
    expect(filterReadablePageIds).toHaveBeenCalledTimes(2);
  });
});

describe("createViewerDashboardListScope", () => {
  const subject = { type: "user" as const, id: "user_1" };
  const page = (id: string, dashboardId: string, widgets: number, holdsChart = false) => ({
    id,
    dashboardId,
    _count: { widgets },
    widgets: holdsChart ? [{ id: `w-${id}` }] : [],
  });

  test("keeps dashboards with an open page and counts only the open pages' widgets", async () => {
    vi.mocked(filterReadableDashboardIdsInWorkspace).mockResolvedValue(new Set(["d1", "d2"]));
    vi.mocked(listDashboardPageScopeRows).mockResolvedValue([
      page("p1", "d1", 2),
      page("p2", "d1", 5),
      page("p3", "d2", 4),
    ]);
    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1"]));
    const scope = createViewerDashboardListScope(subject, "ws_1");

    // d2's only page is limited to another team: like a read of it, the list leaves it out.
    expect(await scope.readable(["d1", "d2", "d3"])).toEqual(new Set(["d1"]));
    expect(filterReadableDashboardIdsInWorkspace).toHaveBeenCalledWith(subject, "ws_1", ["d1", "d2", "d3"]);
    expect(listDashboardPageScopeRows).toHaveBeenCalledWith(["d1", "d2"], undefined);
    expect(scope.widgetCount("d1")).toBe(2);
  });

  test("with a chart filter, keeps only dashboards holding the chart on a page the reader can open", async () => {
    vi.mocked(filterReadableDashboardIdsInWorkspace).mockResolvedValue(new Set(["d1", "d2"]));
    vi.mocked(listDashboardPageScopeRows).mockResolvedValue([
      page("p1", "d1", 1),
      page("p2", "d1", 1, true),
      page("p3", "d2", 1, true),
    ]);
    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1", "p3"]));
    const scope = createViewerDashboardListScope(subject, "ws_1", "chart_1");

    expect(await scope.readable(["d1", "d2"])).toEqual(new Set(["d2"]));
    expect(listDashboardPageScopeRows).toHaveBeenCalledWith(["d1", "d2"], "chart_1");
  });

  test("reads no pages when no dashboard of the batch is readable", async () => {
    vi.mocked(filterReadableDashboardIdsInWorkspace).mockResolvedValue(new Set());
    const scope = createViewerDashboardListScope(subject, "ws_1");

    expect(await scope.readable(["d1"])).toEqual(new Set());
    expect(listDashboardPageScopeRows).not.toHaveBeenCalled();
    expect(scope.widgetCount("d1")).toBe(0);
  });
});

describe("limitEmbeddedChartDashboards", () => {
  const widgets = [
    { id: "w1", chart: { widgets: [{ dashboard: { id: "d1" } }, { dashboard: { id: "d2" } }] } },
    { id: "w2", chart: null },
  ];

  test("leaves every dashboard for a reader who is not a Dashboard Viewer", async () => {
    expect(await limitEmbeddedChartDashboards(member, widgets, null)).toBe(widgets);
    expect(filterReadableDashboardIdsInWorkspace).not.toHaveBeenCalled();
  });

  test("names only the dashboards a viewer can open", async () => {
    vi.mocked(filterReadableDashboardIdsInWorkspace).mockResolvedValue(new Set(["d1"]));
    vi.mocked(listDashboardPageScopeRows).mockResolvedValue([
      { id: "p1", dashboardId: "d1", _count: { widgets: 1 }, widgets: [] },
    ]);
    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1"]));

    expect(await limitEmbeddedChartDashboards(viewer, widgets, null)).toEqual([
      { id: "w1", chart: { widgets: [{ dashboard: { id: "d1" } }] } },
      { id: "w2", chart: null },
    ]);
    expect(filterReadableDashboardIdsInWorkspace).toHaveBeenCalledWith(
      { type: "user", id: "user_1" },
      "ws_1",
      ["d1", "d2"]
    );
  });

  test("does not name a readable dashboard whose pages are all limited away from the viewer", async () => {
    // d2 passes `dashboard.read`, but its only page is limited to another team: a read of it answers 403
    // and the list leaves it out, so a chart must not name it either.
    vi.mocked(filterReadableDashboardIdsInWorkspace).mockResolvedValue(new Set(["d1", "d2"]));
    vi.mocked(listDashboardPageScopeRows).mockResolvedValue([
      { id: "p1", dashboardId: "d1", _count: { widgets: 1 }, widgets: [] },
      { id: "p2", dashboardId: "d2", _count: { widgets: 1 }, widgets: [] },
    ]);
    vi.mocked(filterReadablePageIds).mockResolvedValue(new Set(["p1"]));

    expect(await limitEmbeddedChartDashboards(viewer, widgets, null)).toEqual([
      { id: "w1", chart: { widgets: [{ dashboard: { id: "d1" } }] } },
      { id: "w2", chart: null },
    ]);
    // One batched page read and one batched page check for every dashboard named, never one per dashboard.
    expect(listDashboardPageScopeRows).toHaveBeenCalledTimes(1);
    expect(listDashboardPageScopeRows).toHaveBeenCalledWith(["d1", "d2"], undefined);
    expect(filterReadablePageIds).toHaveBeenCalledTimes(1);
    expect(filterReadablePageIds).toHaveBeenCalledWith({ type: "user", id: "user_1" }, ["p1", "p2"]);
  });

  test("names none for a viewer without a subject", async () => {
    expect(await limitEmbeddedChartDashboards(viewerWithoutSubject, widgets, null)).toEqual([
      { id: "w1", chart: { widgets: [] } },
      { id: "w2", chart: null },
    ]);
  });
});
