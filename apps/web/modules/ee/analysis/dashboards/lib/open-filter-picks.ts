import { isSameValues } from "@/modules/ui/components/table-toolbar/lib/simple-rule";
import { type TDashboardCookieOwner, dashboardCookieName, writeDashboardCookie } from "./dashboard-cookies";
import { exceedsPicksBudget, findPickIssues } from "./dashboard-filter-picks";
import { type TFilterSpec, toRequestFilters } from "./dashboard-filter-rules";
import {
  FILTERS_COOKIE_MAX_AGE_SECONDS,
  type TDashboardFilterState,
  parseStoredJson,
} from "./dashboard-filter-state";
import {
  MAX_DASHBOARD_FILTERS,
  MAX_DASHBOARD_FILTER_PICK_VALUES,
  MAX_DASHBOARD_FILTER_PICK_VALUE_LENGTH,
  type TOpenDashboardFilter,
  dashboardFilterTakesSeveralValues,
} from "./dashboard-filters";

/**
 * What a person picked in the Open filters an editor pinned on a dashboard (ADR-0026), by filter id. Only a
 * filter they changed is in here, an empty list being a change too ("All"); every other one follows the
 * editor's current defaults. Kept as their own filters are: in the page URL (`open[<id>]=<value>`), so the
 * view can be shared, and in a per-dashboard cookie, so a revisit starts from it.
 */
export type TOpenFilterPicks = Record<string, string[]>;

/** An Open filter with the values it applies for this person. */
export type TPickedOpenFilter = {
  filter: TOpenDashboardFilter;
  values: string[];
  /** They changed it, so it no longer follows the editor's defaults. */
  isChanged: boolean;
};

const OPEN_PICK_PARAM = /^open\[([^\]]+)\]$/;

const nonBlank = (values: readonly string[]): string[] => values.filter((value) => value.trim() !== "");

/** Whether the filter still takes a remembered pick: no more values, nor longer ones, than a read does, each of its type. */
const takesPick = (filter: TOpenDashboardFilter, values: string[]): boolean =>
  (values.length <= 1 || dashboardFilterTakesSeveralValues(filter)) &&
  values.length <= MAX_DASHBOARD_FILTER_PICK_VALUES &&
  values.every((value) => value.length <= MAX_DASHBOARD_FILTER_PICK_VALUE_LENGTH) &&
  findPickIssues([filter], { [filter.id]: values }).length === 0;

const toDefault = (filter: TOpenDashboardFilter): TPickedOpenFilter => ({
  filter,
  values: [...filter.values],
  isChanged: false,
});

/**
 * Every Open filter with the values it applies: the person's own where they changed it, the editor's
 * defaults otherwise. A remembered pick the filter no longer takes (its operator was changed) is left out.
 */
export const resolveOpenFilters = (
  openFilters: readonly TOpenDashboardFilter[],
  picks: TOpenFilterPicks
): TPickedOpenFilter[] =>
  openFilters.map((filter) => {
    const own = Object.hasOwn(picks, filter.id) ? nonBlank(picks[filter.id]) : undefined;
    return own !== undefined && takesPick(filter, own)
      ? { filter, values: own, isChanged: true }
      : toDefault(filter);
  });

/**
 * The Open filters as a view applies them (`resolveOpenFilters`), short enough for a read: the last picks
 * go back to the defaults while all the values together are too long, which a changed default or a shared
 * link can make them. The defaults alone fit, since the save checked them.
 */
export const pickOpenFilters = (
  openFilters: readonly TOpenDashboardFilter[],
  picks: TOpenFilterPicks
): TPickedOpenFilter[] => {
  const picked = resolveOpenFilters(openFilters, picks);
  while (exceedsPicksBudget(toRequestFilters(toAppliedOpenFilters(picked)).picks)) {
    const last = picked.findLastIndex(({ isChanged }) => isChanged);
    if (last < 0) break;
    picked[last] = toDefault(picked[last].filter);
  }
  return picked;
};

/** The picks with one filter's replaced. Picking the editor's defaults again is no change of one's own. */
export const setOpenPick = (
  openFilters: readonly TOpenDashboardFilter[],
  picks: TOpenFilterPicks,
  id: string,
  values: readonly string[]
): TOpenFilterPicks => {
  const kept = Object.fromEntries(
    Object.entries(picks).filter(
      ([pickedId]) => pickedId !== id && openFilters.some((filter) => filter.id === pickedId)
    )
  );
  const filter = openFilters.find((candidate) => candidate.id === id);
  if (!filter || isSameValues(filter.values, values)) return kept;
  return { ...kept, [id]: [...values] };
};

/** The Open filters that narrow the charts, as the reads take them: one without a value narrows nothing. */
export const toAppliedOpenFilters = (picked: readonly TPickedOpenFilter[]): TDashboardFilterState[] =>
  picked.flatMap(({ filter, values }) =>
    values.length > 0 ? [{ field: filter.field, operator: filter.operator, values: [...values] }] : []
  );

/**
 * The person's own filters that fit beside the Open ones in a read (`MAX_DASHBOARD_FILTERS`, and the
 * values' length). A change that would not fit is refused as it is made; this is for a view that stopped
 * fitting since, because an editor pinned a filter or gave one a default.
 */
export const fitPersonalFilters = (
  applied: readonly TFilterSpec[],
  personal: readonly TDashboardFilterState[]
): TDashboardFilterState[] => {
  const fitting = personal.slice(0, Math.max(0, MAX_DASHBOARD_FILTERS - applied.length));
  while (fitting.length > 0 && exceedsPicksBudget(toRequestFilters([...applied, ...fitting]).picks)) {
    fitting.pop();
  }
  return fitting;
};

/** The picks in a page URL, or `null` when it has none. */
export const readOpenPicksFromUrl = (searchParams: URLSearchParams): TOpenFilterPicks | null => {
  const picks: TOpenFilterPicks = {};
  for (const [name, value] of searchParams.entries()) {
    const id = OPEN_PICK_PARAM.exec(name)?.[1];
    if (!id) continue;
    const picked = Object.hasOwn(picks, id) ? picks[id] : [];
    picks[id] = [...picked, ...nonBlank([value])];
  }
  return Object.keys(picks).length > 0 ? picks : null;
};

/** Replace the picks in a page URL's parameters, leaving every other parameter as it was. */
export const writeOpenPicksToUrl = (
  searchParams: URLSearchParams,
  picks: TOpenFilterPicks
): URLSearchParams => {
  const next = new URLSearchParams([...searchParams].filter(([name]) => !OPEN_PICK_PARAM.test(name)));
  for (const [id, values] of Object.entries(picks)) {
    for (const value of values.length > 0 ? values : [""]) next.append(`open[${id}]`, value);
  }
  return next;
};

/** The cookie a dashboard remembers a person's picks in its Open filters in. */
export const getOpenPicksCookieName = (owner: TDashboardCookieOwner): string =>
  dashboardCookieName("open_filters", owner);

/** Picks read back from storage, encoded or not, or `{}` for anything malformed. */
export const deserializeOpenPicks = (raw: string | null | undefined): TOpenFilterPicks => {
  if (!raw) return {};
  try {
    const parsed: unknown = parseStoredJson(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((value) => typeof value === "string")
      )
    );
  } catch {
    return {};
  }
};

/** Remember (or forget, when none) a person's picks. Client-only; a no-op on the server. */
export const writeStoredOpenPicks = (owner: TDashboardCookieOwner, picks: TOpenFilterPicks): void =>
  writeDashboardCookie(
    getOpenPicksCookieName(owner),
    Object.keys(picks).length === 0 ? null : encodeURIComponent(JSON.stringify(picks)),
    FILTERS_COOKIE_MAX_AGE_SECONDS
  );
