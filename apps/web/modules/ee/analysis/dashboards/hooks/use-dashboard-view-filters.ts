"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TChartDateRangeInput } from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardCookieOwner } from "../lib/dashboard-cookies";
import {
  ALL_TIME_VALUE,
  CUSTOM_VALUE,
  DATE_FILTER_FROM_PARAM,
  DATE_FILTER_PARAM,
  DATE_FILTER_TO_PARAM,
  type TDashboardDateFilter,
  parseDashboardDateFilter,
  toChartDateRange,
  writeStoredDateFilter,
} from "../lib/dashboard-date-filter";
import {
  type TDashboardFilterState,
  exceedsFiltersBudget,
  keepValidFilters,
  readFiltersFromUrl,
  writeFiltersToUrl,
  writeStoredFilters,
} from "../lib/dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS, type TOpenDashboardFilter } from "../lib/dashboard-filters";
import {
  type TOpenFilterPicks,
  fitPersonalFilters,
  pickOpenFilters,
  readOpenPicksFromUrl,
  resolveOpenFilters,
  setOpenPick,
  toAppliedOpenFilters,
  writeOpenPicksToUrl,
  writeStoredOpenPicks,
} from "../lib/open-filter-picks";
import { isSameStatedFilter } from "../lib/stated-filters";

/** A person's view of the dashboard's filters: their own ones, and what they changed in the Open ones. */
type TFilterView = { personal: TDashboardFilterState[]; picks: TOpenFilterPicks };

/**
 * The date range and filters this person views the dashboard with. A choice pinned in the URL (a shared
 * link, back/forward) wins; otherwise the one this viewer last made here, seeded from the cookie so the
 * first fetch is already filtered. A pinned URL param is intentionally NOT written back to the cookie, so
 * opening a shared link never overwrites the viewer's own saved preference.
 */
export const useDashboardViewFilters = ({
  cookieOwner,
  storedDateFilter,
  storedFilters,
  storedOpenPicks,
  openFilters,
  isViewingAs,
}: Readonly<{
  /** Whose view of which dashboard is remembered. */
  cookieOwner: TDashboardCookieOwner;
  /** The Open filters an editor pinned, with the defaults everyone starts from. */
  openFilters: readonly TOpenDashboardFilter[];
  storedOpenPicks: TOpenFilterPicks;
  storedDateFilter: TDashboardDateFilter | null;
  storedFilters: TDashboardFilterState[];
  /** Viewing as someone is a preview: its choices never replace the viewer's own remembered ones. */
  isViewingAs: boolean;
}>) => {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { t } = useTranslation();

  const [chosenDateFilter, setChosenDateFilter] = useState(storedDateFilter);
  const urlDateFilter = useMemo(
    () => parseDashboardDateFilter(Object.fromEntries(searchParams.entries())),
    [searchParams]
  );
  const dateFilter = urlDateFilter ?? chosenDateFilter;
  // Stable across renders for the same filter, so the memoized widgets do not re-render on every one.
  const dateRangeKey = JSON.stringify(toChartDateRange(dateFilter));
  const dateRange = useMemo(() => JSON.parse(dateRangeKey) as TChartDateRangeInput | null, [dateRangeKey]);

  // The filters follow the date's rule: pinned in the URL wins, otherwise the ones this person last set here.
  // A remembered value stays applied even where it no longer occurs. The URL carries the person's own filters
  // and their picks in the Open ones together, so either of them pins the whole view. The picks to remember
  // are kept apart from the view: a shared link's view never becomes this person's own, and once its last
  // filter is taken off, the bare URL shows none rather than their older picks.
  const [chosenView, setChosenView] = useState<TFilterView>({
    personal: storedFilters,
    picks: storedOpenPicks,
  });
  const [rememberedPicks, setRememberedPicks] = useState(storedOpenPicks);
  const urlView = useMemo((): TFilterView | null => {
    const params = new URLSearchParams(searchParams.toString());
    const personal = readFiltersFromUrl(params);
    const picks = readOpenPicksFromUrl(params);
    return personal || picks ? { personal: personal ?? [], picks: picks ?? {} } : null;
  }, [searchParams]);
  const viewKey = JSON.stringify([urlView ?? chosenView, openFilters]);
  const { picks, pickedOpenFilters, personalFilters, filters, isCut } = useMemo(() => {
    const [view, open] = JSON.parse(viewKey) as [TFilterView, TOpenDashboardFilter[]];
    const picked = pickOpenFilters(open, view.picks);
    const appliedOpen = toAppliedOpenFilters(picked);
    const personal = fitPersonalFilters(appliedOpen, view.personal);
    return {
      picks: view.picks,
      pickedOpenFilters: picked,
      personalFilters: personal,
      filters: [...appliedOpen, ...personal],
      isCut: personal.length < view.personal.length,
    };
  }, [viewKey]);

  // An editor's pin can push the last of a person's own filters out: say so, rather than drop it silently.
  useEffect(() => {
    if (!isCut) return;
    toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }), {
      id: "dashboard-filters-cut",
    });
  }, [isCut, t]);

  const applyDateFilterToUrl = useCallback(
    (filter: TDashboardDateFilter | null) => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete(DATE_FILTER_PARAM);
      params.delete(DATE_FILTER_FROM_PARAM);
      params.delete(DATE_FILTER_TO_PARAM);

      if (filter?.type === "all-time") {
        params.set(DATE_FILTER_PARAM, ALL_TIME_VALUE);
      } else if (filter?.type === "preset") {
        params.set(DATE_FILTER_PARAM, filter.value);
      } else if (filter?.type === "custom") {
        params.set(DATE_FILTER_PARAM, CUSTOM_VALUE);
        params.set(DATE_FILTER_FROM_PARAM, filter.range[0]);
        params.set(DATE_FILTER_TO_PARAM, filter.range[1]);
      }

      // A shallow history entry: the widgets refetch through their queries, so the page itself has
      // nothing to re-render on the server. Next.js keeps `useSearchParams` in step with it.
      const queryString = params.toString();
      window.history.pushState(null, "", queryString ? `${pathname}?${queryString}` : pathname);
    },
    [pathname, searchParams]
  );

  const handleDateFilterChange = useCallback(
    (filter: TDashboardDateFilter | null) => {
      // Persist the choice (cookie) so it survives across sessions and seeds the next visit's first
      // fetch, then reflect it in the URL so the view can be shared.
      if (!isViewingAs) writeStoredDateFilter(cookieOwner, filter);
      setChosenDateFilter(filter);
      applyDateFilterToUrl(filter);
    },
    [applyDateFilterToUrl, cookieOwner, isViewingAs]
  );

  /**
   * Remember the filters (cookies) for the next visit, then pin them in the URL so the view can be shared.
   * `remembered` are the picks to remember: those this person made themselves, never the ones a shared
   * link brought. Returns whether the view fits what a read takes.
   */
  const applyView = useCallback(
    (next: TFilterView, remembered: TOpenFilterPicks, open = openFilters): boolean => {
      const personal = keepValidFilters(next.personal);
      const appliedOpen = toAppliedOpenFilters(resolveOpenFilters(open, next.picks));
      const isOverCap =
        personal.length >= MAX_DASHBOARD_FILTERS && next.personal.length > MAX_DASHBOARD_FILTERS;
      if (isOverCap || appliedOpen.length + personal.length > MAX_DASHBOARD_FILTERS) {
        toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
        return false;
      }
      // The filters travel in every chart read's URL, so their values are bounded as the API bounds them.
      if (exceedsFiltersBudget([...appliedOpen, ...personal])) {
        toast.error(t("workspace.analysis.dashboards.filter_picks_too_long"));
        return false;
      }
      if (!isViewingAs) {
        writeStoredFilters(cookieOwner, personal);
        writeStoredOpenPicks(cookieOwner, remembered);
      }
      setChosenView({ personal, picks: next.picks });
      setRememberedPicks(remembered);
      const params = writeOpenPicksToUrl(
        writeFiltersToUrl(new URLSearchParams(searchParams.toString()), personal),
        next.picks
      );
      const queryString = params.toString();
      window.history.pushState(null, "", queryString ? `${pathname}?${queryString}` : pathname);
      return true;
    },
    [cookieOwner, openFilters, pathname, searchParams, t, isViewingAs]
  );

  // The view as it stands, for what follows a save: the person can change it while the save runs.
  const latestView = useRef({ applyView, personal: personalFilters, picks, remembered: rememberedPicks });
  useEffect(() => {
    latestView.current = { applyView, personal: personalFilters, picks, remembered: rememberedPicks };
  }, [applyView, personalFilters, picks, rememberedPicks]);

  /**
   * Change the person's own filters together with their values in some Open filters, by filter id; an empty
   * list is All. `false`, with nothing changed, when they do not fit.
   */
  const handleViewChange = useCallback(
    (personal: TDashboardFilterState[], openPicks: TOpenFilterPicks): boolean => {
      const withPicks = (current: TOpenFilterPicks) =>
        Object.entries(openPicks).reduce(
          (next, [id, values]) => setOpenPick(openFilters, next, id, values),
          current
        );
      return applyView({ personal, picks: withPicks(picks) }, withPicks(rememberedPicks));
    },
    [applyView, openFilters, picks, rememberedPicks]
  );
  const handleFiltersChange = useCallback(
    (personal: TDashboardFilterState[]) => {
      handleViewChange(personal, {});
    },
    [handleViewChange]
  );
  /** Change the person's own values of one Open filter; an empty list is All. `false` when they do not fit. */
  const handleOpenPickChange = useCallback(
    (id: string, values: string[]): boolean => handleViewChange(personalFilters, { [id]: values }),
    [handleViewChange, personalFilters]
  );
  /** Follow the editor's defaults of one Open filter again, as `saved` holds them by now. */
  const forgetOpenPick = useCallback((id: string, saved: readonly TOpenDashboardFilter[]) => {
    const view = latestView.current;
    // Values picked while the save ran are no longer the defaults, so they stay.
    const follow = (current: TOpenFilterPicks): TOpenFilterPicks =>
      Object.hasOwn(current, id) ? setOpenPick(saved, current, id, current[id]) : current;
    view.applyView({ personal: view.personal, picks: follow(view.picks) }, follow(view.remembered), saved);
  }, []);
  /** Take a filter off the person's own, once everyone has it; one added meanwhile stays. */
  const dropPersonalFilter = useCallback((dropped: TDashboardFilterState) => {
    const view = latestView.current;
    const personal = view.personal.filter((filter) => !isSameStatedFilter(filter, dropped));
    view.applyView({ personal, picks: view.picks }, view.remembered);
  }, []);
  /** Keep a filter that was everyone's as the person's own; `saved` are the Open filters left by then. */
  const addPersonalFilter = useCallback(
    (added: TDashboardFilterState, saved: readonly TOpenDashboardFilter[]) => {
      const view = latestView.current;
      const personal = view.personal.filter((filter) => !isSameStatedFilter(filter, added));
      const keptIds = new Set(saved.map(({ id }) => id));
      const kept = (current: TOpenFilterPicks): TOpenFilterPicks =>
        Object.fromEntries(Object.entries(current).filter(([id]) => keptIds.has(id)));
      view.applyView(
        { personal: [...personal, added], picks: kept(view.picks) },
        kept(view.remembered),
        saved
      );
    },
    []
  );
  /** Drop the person's own filters and put every Open filter back to its defaults. */
  const clearFilters = useCallback(() => {
    applyView({ personal: [], picks: {} }, {});
  }, [applyView]);

  return {
    dateFilter,
    dateRange,
    /** What the charts are read with: the Open filters that hold a value, then the person's own. */
    filters,
    personalFilters,
    pickedOpenFilters,
    handleDateFilterChange,
    handleViewChange,
    handleFiltersChange,
    handleOpenPickChange,
    forgetOpenPick,
    dropPersonalFilter,
    addPersonalFilter,
    clearFilters,
  };
};
