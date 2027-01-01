/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { usePathname, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { writeStoredDateFilter } from "../lib/dashboard-date-filter";
import { type TDashboardFilterState, writeStoredFilters } from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS, type TOpenDashboardFilter } from "../lib/dashboard-filters";
import { writeStoredOpenPicks } from "../lib/open-filter-picks";
import { useDashboardViewFilters } from "./use-dashboard-view-filters";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

vi.mock("../lib/dashboard-date-filter", async (importActual) => ({
  ...(await importActual<typeof import("../lib/dashboard-date-filter")>()),
  writeStoredDateFilter: vi.fn(),
}));

vi.mock("../lib/dashboard-filter-state", async (importActual) => ({
  ...(await importActual<typeof import("../lib/dashboard-filter-state")>()),
  writeStoredFilters: vi.fn(),
}));

vi.mock("../lib/open-filter-picks", async (importActual) => ({
  ...(await importActual<typeof import("../lib/open-filter-picks")>()),
  writeStoredOpenPicks: vi.fn(),
}));

const FIELDS: Record<string, string> = {
  country: "FeedbackRecords.sourceName",
  city: "FeedbackRecords.valueText",
};

const filter = (name: string, values = ["x"]): TDashboardFilterState => ({
  field: FIELDS[name] ?? "FeedbackRecords.sourceName",
  operator: "equals",
  values,
});

const open = (id: string, values: string[]): TOpenDashboardFilter => ({
  id,
  field: "FeedbackRecords.valueText",
  operator: "contains",
  label: "Text",
  values,
});

const OWNER = { dashboardId: "d1", userId: "u1" };

const setup = ({
  isViewingAs = false,
  search = "",
  openFilters = [] as TOpenDashboardFilter[],
  storedOpenPicks = {},
} = {}) => {
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(search) as never);
  return renderHook(() =>
    useDashboardViewFilters({
      cookieOwner: OWNER,
      storedDateFilter: { type: "all-time" },
      storedFilters: [filter("country")],
      storedOpenPicks,
      openFilters,
      isViewingAs,
    })
  );
};

describe("useDashboardViewFilters", () => {
  beforeEach(() => {
    vi.mocked(usePathname).mockReturnValue("/workspaces/w1/dashboards/d1");
    vi.spyOn(window.history, "pushState").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  test("starts from what this viewer last chose here", () => {
    const { result } = setup();
    expect(result.current.dateFilter).toEqual({ type: "all-time" });
    expect(result.current.filters).toEqual([filter("country")]);
  });

  test("what follows a save leaves alone what the person changed while it ran", () => {
    const pinned = [open("o1", ["Free"])];
    const { result } = setup({ openFilters: [open("o1", ["Pro"])], storedOpenPicks: { o1: ["Free"] } });
    const { forgetOpenPick, dropPersonalFilter } = result.current;

    act(() => result.current.handleFiltersChange([filter("country"), filter("city")]));
    act(() => dropPersonalFilter(filter("country")));
    expect(result.current.personalFilters).toEqual([filter("city")]);

    act(() => forgetOpenPick("o1", pinned));
    expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, {});
    expect(result.current.personalFilters).toEqual([filter("city")]);

    act(() => {
      result.current.handleOpenPickChange("o1", ["Enterprise"]);
    });
    act(() => forgetOpenPick("o1", pinned));
    expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { o1: ["Enterprise"] });
  });

  test("keeps a filter that was everyone's as the person's own, without the pick it had", () => {
    const { result } = setup({
      openFilters: [open("o1", ["Pro"]), open("o2", [])],
      storedOpenPicks: { o1: ["Free"], o2: ["Max"] },
    });
    act(() => result.current.addPersonalFilter(filter("city", ["Free"]), [open("o2", [])]));
    expect(result.current.personalFilters).toEqual([filter("country"), filter("city", ["Free"])]);
    expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { o2: ["Max"] });
  });

  test("a date range pinned in the URL wins over the remembered one", () => {
    const { result } = setup({ search: "dateRange=custom&dateRangeFrom=2026-01-01&dateRangeTo=2026-01-31" });
    expect(result.current.dateFilter).toEqual({ type: "custom", range: ["2026-01-01", "2026-01-31"] });
  });

  test("remembers a date range and pins it in the URL", () => {
    const { result } = setup();
    act(() => result.current.handleDateFilterChange({ type: "preset", value: "last7Days" }));
    expect(writeStoredDateFilter).toHaveBeenCalledWith(OWNER, { type: "preset", value: "last7Days" });
    expect(window.history.pushState).toHaveBeenCalledWith(
      null,
      "",
      "/workspaces/w1/dashboards/d1?dateRange=last7Days"
    );
  });

  test("clearing the date range leaves the bare path", () => {
    const { result } = setup({ search: "dateRange=all+time" });
    act(() => result.current.handleDateFilterChange(null));
    expect(window.history.pushState).toHaveBeenCalledWith(null, "", "/workspaces/w1/dashboards/d1");
  });

  test("viewing as someone never replaces the viewer's own remembered choices", () => {
    const { result } = setup({ isViewingAs: true });
    act(() => result.current.handleDateFilterChange({ type: "all-time" }));
    act(() => result.current.handleFiltersChange([filter("city")]));
    expect(writeStoredDateFilter).not.toHaveBeenCalled();
    expect(writeStoredFilters).not.toHaveBeenCalled();
    expect(result.current.filters).toEqual([filter("city")]);
  });

  test("remembers the filters and applies them", () => {
    const { result } = setup();
    act(() => result.current.handleFiltersChange([filter("city")]));
    expect(writeStoredFilters).toHaveBeenCalledWith(OWNER, [filter("city")]);
    expect(result.current.filters).toEqual([filter("city")]);
    expect(window.history.pushState).toHaveBeenCalled();
  });

  test("refuses more filters than a dashboard takes", () => {
    const { result } = setup();
    const tooMany = Array.from({ length: MAX_DASHBOARD_FILTERS + 1 }, (_, index) =>
      filter("country", [`v${index}`])
    );
    act(() => result.current.handleFiltersChange(tooMany));
    expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_limit_reached");
    expect(result.current.filters).toEqual([filter("country")]);
  });

  test("refuses filter values too long to travel in a chart read's URL", () => {
    const { result } = setup();
    act(() => result.current.handleFiltersChange([filter("city", ["x".repeat(20_000)])]));
    expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_picks_too_long");
    expect(writeStoredFilters).not.toHaveBeenCalled();
  });

  describe("Open filters (ENG-8566)", () => {
    test("apply the defaults until changed, before the person's own filters", () => {
      const { result } = setup({ openFilters: [open("a", ["slow"]), open("b", [])] });
      expect(result.current.filters).toEqual([
        { field: "FeedbackRecords.valueText", operator: "contains", values: ["slow"] },
        filter("country"),
      ]);
      expect(result.current.personalFilters).toEqual([filter("country")]);
    });

    test("remember only the one that was changed, and put it in the URL beside the own filters", () => {
      const { result } = setup({ openFilters: [open("a", ["slow"]), open("b", ["app"])] });
      act(() => void result.current.handleOpenPickChange("a", []));
      expect(writeStoredOpenPicks).toHaveBeenCalledWith(OWNER, { a: [] });
      expect(result.current.pickedOpenFilters.map(({ values }) => values)).toEqual([[], ["app"]]);
      const url = String(vi.mocked(window.history.pushState).mock.lastCall?.[2]);
      const params = new URLSearchParams(url.split("?")[1]);
      expect(params.get("open[a]")).toBe("");
      expect(params.has("open[b]")).toBe(false);
      expect(params.get("filter[f1]")).toBe("equals:FeedbackRecords.sourceName");
    });

    test("a shared link shows its picks and no filters of the reader's own", () => {
      const { result } = setup({
        search: "open[a]=billing",
        openFilters: [open("a", ["slow"])],
        storedOpenPicks: { a: ["mine"] },
      });
      expect(result.current.filters).toEqual([
        { field: "FeedbackRecords.valueText", operator: "contains", values: ["billing"] },
      ]);
    });

    test("changing something else in a shared link never remembers the link's picks", () => {
      const { result } = setup({
        search: "open[a]=billing",
        openFilters: [open("a", ["slow"]), open("b", [])],
        storedOpenPicks: { a: ["mine"] },
      });
      act(() => result.current.handleFiltersChange([filter("country")]));
      expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { a: ["mine"] });
      act(() => void result.current.handleOpenPickChange("b", ["own"]));
      expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { a: ["mine"], b: ["own"] });
      const url = String(vi.mocked(window.history.pushState).mock.lastCall?.[2]);
      expect(new URLSearchParams(url.split("?")[1]).get("open[a]")).toBe("billing");
    });

    test("taking off a shared link's last filter shows none, not the reader's older picks", () => {
      const { result, rerender } = setup({
        search: "filter[f1]=equals:FeedbackRecords.sourceName&picks[f1]=x",
        openFilters: [open("a", ["slow"])],
        storedOpenPicks: { a: ["mine"] },
      });
      const defaults = { field: "FeedbackRecords.valueText", operator: "contains", values: ["slow"] };
      act(() => result.current.handleFiltersChange([]));
      const url = String(vi.mocked(window.history.pushState).mock.lastCall?.[2]);
      expect(url).toBe("/workspaces/w1/dashboards/d1");
      vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as never);
      rerender();
      expect(result.current.filters).toEqual([defaults]);
      // They are still remembered for the next visit.
      expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { a: ["mine"] });
      act(() => result.current.handleFiltersChange([filter("city")]));
      expect(writeStoredOpenPicks).toHaveBeenLastCalledWith(OWNER, { a: ["mine"] });
    });

    test("says so when a new pin pushes out the last of the person's own filters", () => {
      const full = Array.from({ length: MAX_DASHBOARD_FILTERS }, (_, index) => open(`o${index}`, ["x"]));
      const { result } = setup({ openFilters: full });
      expect(result.current.personalFilters).toEqual([]);
      expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_limit_reached", {
        id: "dashboard-filters-cut",
      });
    });

    test("Clear all forgets the picks and the own filters, so the defaults apply again", () => {
      const { result } = setup({ openFilters: [open("a", ["slow"])], storedOpenPicks: { a: ["mine"] } });
      act(() => result.current.clearFilters());
      expect(writeStoredOpenPicks).toHaveBeenCalledWith(OWNER, {});
      expect(writeStoredFilters).toHaveBeenCalledWith(OWNER, []);
      expect(result.current.filters).toEqual([
        { field: "FeedbackRecords.valueText", operator: "contains", values: ["slow"] },
      ]);
    });

    test("count towards the limit while they hold a value", () => {
      const full = Array.from({ length: MAX_DASHBOARD_FILTERS - 1 }, (_, index) => open(`o${index}`, ["x"]));
      const { result } = setup({ openFilters: [...full, open("empty", [])] });
      act(() => void result.current.handleOpenPickChange("empty", ["y"]));
      expect(toast.error).toHaveBeenCalledWith("workspace.analysis.dashboards.filter_limit_reached");
      expect(result.current.filters).toHaveLength(MAX_DASHBOARD_FILTERS);
      expect(writeStoredOpenPicks).not.toHaveBeenCalled();
    });
  });
});
