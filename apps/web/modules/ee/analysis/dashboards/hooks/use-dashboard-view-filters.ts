"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TChartDateRangeInput } from "@/modules/ee/analysis/lib/api-client";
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
  setOpenPick,
  toAppliedOpenFilters,
  writeOpenPicksToUrl,
  writeStoredOpenPicks,
} from "../lib/open-filter-picks";

/** A person's view of the dashboard's filters: their own ones, and what they changed in the Open ones. */
type TFilterView = { personal: TDashboardFilterState[]; picks: TOpenFilterPicks };

/**
 * The date range and filters this person views the dashboard with. A choice pinned in the URL (a shared
 * link, back/forward) wins; otherwise the one this viewer last made here, seeded from the cookie so the
 * first fetch is already filtered. A pinned URL param is intentionally NOT written back to the cookie, so
 * opening a shared link never overwrites the viewer's own saved preference.
 */
export const useDashboardViewFilters = ({
  dashboardId,
  storedDateFilter,
  storedFilters,
  storedOpenPicks,
  openFilters,
  isViewingAs,
}: Readonly<{
  dashboardId: string;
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
  // and their picks in the Open ones together, so either of them pins the whole view.
  const [chosenView, setChosenView] = useState<TFilterView>({
    personal: storedFilters,
    picks: storedOpenPicks,
  });
  const urlView = useMemo((): TFilterView | null => {
    const params = new URLSearchParams(searchParams.toString());
    const personal = readFiltersFromUrl(params);
    const picks = readOpenPicksFromUrl(params);
    return personal || picks ? { personal: personal ?? [], picks: picks ?? {} } : null;
  }, [searchParams]);
  const viewKey = JSON.stringify([urlView ?? chosenView, openFilters]);
  const { picks, pickedOpenFilters, personalFilters, filters } = useMemo(() => {
    const [view, open] = JSON.parse(viewKey) as [TFilterView, TOpenDashboardFilter[]];
    const picked = pickOpenFilters(open, view.picks);
    const appliedOpen = toAppliedOpenFilters(picked);
    const personal = fitPersonalFilters(appliedOpen, view.personal);
    return {
      picks: view.picks,
      pickedOpenFilters: picked,
      personalFilters: personal,
      filters: [...appliedOpen, ...personal],
    };
  }, [viewKey]);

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
      if (!isViewingAs) writeStoredDateFilter(dashboardId, filter);
      setChosenDateFilter(filter);
      applyDateFilterToUrl(filter);
    },
    [applyDateFilterToUrl, dashboardId, isViewingAs]
  );

  // Remember the filters (cookies) for the next visit, then pin them in the URL so the view can be shared.
  const applyView = useCallback(
    (next: TFilterView): boolean => {
      const personal = keepValidFilters(next.personal);
      const appliedOpen = toAppliedOpenFilters(pickOpenFilters(openFilters, next.picks));
      const isCut = personal.length >= MAX_DASHBOARD_FILTERS && next.personal.length > MAX_DASHBOARD_FILTERS;
      if (isCut || appliedOpen.length + personal.length > MAX_DASHBOARD_FILTERS) {
        toast.error(t("workspace.analysis.dashboards.filter_limit_reached", { max: MAX_DASHBOARD_FILTERS }));
        return false;
      }
      // The filters travel in every chart read's URL, so their values are bounded as the API bounds them.
      if (exceedsFiltersBudget([...appliedOpen, ...personal])) {
        toast.error(t("workspace.analysis.dashboards.filter_picks_too_long"));
        return false;
      }
      if (!isViewingAs) {
        writeStoredFilters(dashboardId, personal);
        writeStoredOpenPicks(dashboardId, next.picks);
      }
      setChosenView({ personal, picks: next.picks });
      const params = writeOpenPicksToUrl(
        writeFiltersToUrl(new URLSearchParams(searchParams.toString()), personal),
        next.picks
      );
      const queryString = params.toString();
      window.history.pushState(null, "", queryString ? `${pathname}?${queryString}` : pathname);
      return true;
    },
    [dashboardId, openFilters, pathname, searchParams, t, isViewingAs]
  );

  const handleFiltersChange = useCallback(
    (personal: TDashboardFilterState[]) => void applyView({ personal, picks }),
    [applyView, picks]
  );
  /** Change the person's own values of one Open filter; an empty list is All. */
  const handleOpenPickChange = useCallback(
    (id: string, values: string[]) =>
      void applyView({ personal: personalFilters, picks: setOpenPick(openFilters, picks, id, values) }),
    [applyView, openFilters, personalFilters, picks]
  );
  /** Follow the editor's defaults of one Open filter again. */
  const forgetOpenPick = useCallback(
    (id: string) => {
      const { [id]: _forgotten, ...rest } = picks;
      applyView({ personal: personalFilters, picks: rest });
    },
    [applyView, personalFilters, picks]
  );
  /** Drop the person's own filters and put every Open filter back to its defaults. */
  const clearFilters = useCallback(() => void applyView({ personal: [], picks: {} }), [applyView]);

  return {
    dateFilter,
    dateRange,
    /** What the charts are read with: the Open filters that hold a value, then the person's own. */
    filters,
    personalFilters,
    pickedOpenFilters,
    handleDateFilterChange,
    handleFiltersChange,
    handleOpenPickChange,
    forgetOpenPick,
    clearFilters,
  };
};
