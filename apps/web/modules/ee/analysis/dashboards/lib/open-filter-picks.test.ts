import { describe, expect, test } from "vitest";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import { MAX_DASHBOARD_FILTERS, type TOpenDashboardFilter } from "./dashboard-filters";
import {
  deserializeOpenPicks,
  fitPersonalFilters,
  pickOpenFilters,
  readOpenPicksFromUrl,
  setOpenPick,
  toAppliedOpenFilters,
  writeOpenPicksToUrl,
} from "./open-filter-picks";

const SOURCE = "clof000000000000000000001";
const TEXT = "clof000000000000000000002";
const source = (values: string[]): TOpenDashboardFilter => ({
  id: SOURCE,
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  label: "Source",
  values,
});
const text: TOpenDashboardFilter = {
  id: TEXT,
  field: "FeedbackRecords.valueText",
  operator: "contains",
  label: "Text",
  values: [],
};
const own = (value: string): TDashboardFilterState => ({
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  values: [value],
});

describe("pickOpenFilters", () => {
  test("follows the editor's defaults until the person changes the filter", () => {
    expect(pickOpenFilters([source(["Web"])], {})).toEqual([
      { filter: source(["Web"]), values: ["Web"], isChanged: false },
    ]);
    // The editor changes the default: it reaches whoever left the filter alone, and nobody else.
    const changed = [source(["App"])];
    expect(pickOpenFilters(changed, {})[0].values).toEqual(["App"]);
    expect(pickOpenFilters(changed, { [SOURCE]: ["Email"] })[0].values).toEqual(["Email"]);
  });

  test("keeps All as a pick of one's own, over a default", () => {
    const picked = pickOpenFilters([source(["Web"])], { [SOURCE]: [] });
    expect(picked[0]).toMatchObject({ values: [], isChanged: true });
    expect(toAppliedOpenFilters(picked)).toEqual([]);
  });

  test("leaves out a pick the filter no longer takes, and one of a filter that is gone", () => {
    const picks = { [TEXT]: ["a", "b"], clof000000000000000000009: ["x"] };
    expect(pickOpenFilters([text], picks)).toEqual([{ filter: text, values: [], isChanged: false }]);
    const score: TOpenDashboardFilter = { ...text, field: "FeedbackRecords.valueNumber", operator: "gt" };
    expect(pickOpenFilters([score], { [TEXT]: ["many"] })[0].isChanged).toBe(false);
  });
});

describe("pickOpenFilters over a read's budget", () => {
  test("leaves out a pick with more values, or a longer one, than a read takes", () => {
    const many = Array.from({ length: 101 }, (_, index) => `v${index}`);
    expect(pickOpenFilters([source(["Web"])], { [SOURCE]: many })[0].values).toEqual(["Web"]);
    expect(pickOpenFilters([text], { [TEXT]: ["x".repeat(1001)] })[0].isChanged).toBe(false);
    expect(pickOpenFilters([text], { [TEXT]: ["x".repeat(1000)] })[0].isChanged).toBe(true);
  });

  test("puts the last picks back to the defaults until all the values fit", () => {
    const long = (letter: string) => Array.from({ length: 3 }, (_, index) => letter.repeat(900 + index));
    const first = source(["Web"]);
    const second = { ...source(["App"]), id: "clof000000000000000000008" };
    const picked = pickOpenFilters([first, second], { [first.id]: long("a"), [second.id]: long("b") });
    expect(picked.map(({ isChanged }) => isChanged)).toEqual([true, false]);
    expect(picked[1].values).toEqual(["App"]);
  });
});

describe("setOpenPick", () => {
  test("takes a pick beside a default that repeats a value for a change", () => {
    expect(setOpenPick([source(["Web", "Web"])], {}, SOURCE, ["Web", "Email"])).toEqual({
      [SOURCE]: ["Web", "Email"],
    });
  });

  test("records a change, forgets it when it is the default again, and drops filters that are gone", () => {
    const filters = [source(["Web"])];
    const changed = setOpenPick(filters, { gone: ["x"] }, SOURCE, ["App"]);
    expect(changed).toEqual({ [SOURCE]: ["App"] });
    expect(setOpenPick(filters, changed, SOURCE, [])).toEqual({ [SOURCE]: [] });
    expect(setOpenPick(filters, changed, SOURCE, ["Web"])).toEqual({});
    // Ticked in another order, they are still the defaults.
    expect(setOpenPick([source(["Web", "App"])], {}, SOURCE, ["App", "Web"])).toEqual({});
  });
});

describe("fitPersonalFilters", () => {
  test("leaves room for the Open filters that apply", () => {
    const personal = Array.from({ length: MAX_DASHBOARD_FILTERS }, (_, index) => own(`v${index}`));
    expect(fitPersonalFilters([], personal)).toHaveLength(MAX_DASHBOARD_FILTERS);
    expect(fitPersonalFilters([own("a"), own("b")], personal)).toEqual(
      personal.slice(0, MAX_DASHBOARD_FILTERS - 2)
    );
  });

  test("drops the last ones when the values are too long for a read", () => {
    const long = Array.from({ length: 6 }, (_, index) => own(`${index}`.repeat(900)));
    const kept = fitPersonalFilters([], long);
    expect(kept).toHaveLength(4);
    expect(kept).toEqual(long.slice(0, kept.length));
  });
});

describe("the page URL and the cookie", () => {
  test("carry several values, All and awkward characters, next to the other parameters", () => {
    const picks = { [SOURCE]: ["Web", "50% & more"], [TEXT]: [] };
    const params = writeOpenPicksToUrl(new URLSearchParams("dateRange=today&open[old]=x"), picks);
    expect(params.get("dateRange")).toBe("today");
    expect(readOpenPicksFromUrl(new URLSearchParams(params.toString()))).toEqual(picks);
    expect(readOpenPicksFromUrl(new URLSearchParams("dateRange=today"))).toBeNull();
    expect(deserializeOpenPicks(encodeURIComponent(JSON.stringify(picks)))).toEqual(picks);
    expect(deserializeOpenPicks(JSON.stringify(picks))).toEqual(picks);
  });

  test("anything malformed in the cookie is no pick", () => {
    expect(deserializeOpenPicks("{")).toEqual({});
    expect(deserializeOpenPicks("[1]")).toEqual({});
    expect(deserializeOpenPicks(JSON.stringify({ a: "Web", b: ["App"] }))).toEqual({ b: ["App"] });
    expect(deserializeOpenPicks(undefined)).toEqual({});
  });
});
