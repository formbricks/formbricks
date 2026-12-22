import {
  ACCOUNT,
  ACCOUNT_FILTER,
  CHANNEL,
  CHANNEL_FILTER,
  CLOCK,
  COLLECTED_AT,
  FILTERS,
  PRODUCT,
  REGION,
  REGION_FILTER,
  chart,
  everyField,
  filter,
  record,
  runValues,
} from "./__mocks__/filter-value-query-fixtures";
import { describe, expect, test } from "vitest";
import type { TChartQuery, TCubeFilter } from "@formbricks/types/analysis";
import {
  MAX_FILTER_CONDITIONS,
  countFilterConditions,
  validateChartQuery,
} from "@/modules/ee/analysis/lib/chart-query-validator";
import { type TMemoryRecord, recordMatches, runMemoryDimensionQuery } from "./cube-memory-test-utils";
import type { TDashboardFilterPicks } from "./dashboard-filters";
import {
  FILTER_VALUE_GROUP_LIMIT,
  type TFilterValueChart,
  buildBoundedChartQueries,
  buildFilterValueQueries,
  isGroupBoundedChart,
  resolveBoundedChartValues,
  valuesWhoseLabelMatches,
  withValueLabels,
} from "./filter-value-query";

/**
 * A chart's own rows, the way Cube groups them: by its dimensions, counted, kept by its count rules
 * (HAVING), ordered by count descending and cut by limit and offset. Enough for the bounded-chart tests.
 */
const runGroupQuery = (records: TMemoryRecord[], query: TChartQuery): Record<string, string | number>[] => {
  const dimensions = query.dimensions ?? [];
  const recordRules = (query.filters ?? []).filter(
    (rule) => !("member" in rule && rule.member === "FeedbackRecords.count")
  );
  const countRules = (query.filters ?? []).flatMap((rule) =>
    "member" in rule && rule.member === "FeedbackRecords.count" ? [rule] : []
  );
  const groups = new Map<string, { row: Record<string, string>; count: number }>();
  for (const r of records) {
    if (!recordMatches(r, { ...query, filters: recordRules })) continue;
    const row = Object.fromEntries(dimensions.map((d) => [d, r[d] ?? ""]));
    const key = JSON.stringify(row);
    const group = groups.get(key) ?? { row, count: 0 };
    group.count += 1;
    groups.set(key, group);
  }
  const kept = [...groups.values()].filter(({ count }) =>
    countRules.every((rule) => count > Number(rule.values?.[0]))
  );
  kept.sort((a, b) => b.count - a.count || JSON.stringify(a.row).localeCompare(JSON.stringify(b.row)));
  const from = query.offset ?? 0;
  return kept
    .slice(from, query.limit === undefined ? undefined : from + query.limit)
    .map(({ row, count }) => ({ ...row, "FeedbackRecords.count": count }));
};

/** Both phases for the bounded charts, in memory: their own rows, then the values within their groups. */
const runBounded = (records: TMemoryRecord[], input: Parameters<typeof buildFilterValueQueries>[0]) =>
  buildBoundedChartQueries(input).flatMap((group) => {
    const resolved = resolveBoundedChartValues({
      filter: input.filter,
      group,
      rows: runGroupQuery(records, group.query),
      search: input.search,
    });
    if (resolved.type === "values") return resolved.values;
    if (resolved.type === "query") {
      return runMemoryDimensionQuery(records, resolved.query.query).map((row) => row[input.filter.field]);
    }
    return [];
  });

describe("charts bounded by their own groups: top-N and HAVING (S6)", () => {
  const COUNT = "FeedbackRecords.count";
  const PRODUCT_LIST = filter("3", PRODUCT, "Product");
  const records = [
    record({ [ACCOUNT]: "a1", [PRODUCT]: "Alpha", [REGION]: "North" }),
    record({ [ACCOUNT]: "a2", [PRODUCT]: "Alpha", [REGION]: "North" }),
    record({ [ACCOUNT]: "a3", [PRODUCT]: "Alpha", [REGION]: "South" }),
    record({ [ACCOUNT]: "b1", [PRODUCT]: "Beta", [REGION]: "South" }),
  ];
  const topProduct: TFilterValueChart = {
    datasetId: "ds_a",
    query: { measures: [COUNT], dimensions: [PRODUCT], order: [[COUNT, "desc"]], limit: 1 },
  };
  const base = {
    filters: FILTERS,
    picks: {},
    dateFilter: null,
    clock: CLOCK,
    datasetHasField: everyField,
  };

  test("a chart with a limit, an offset, or a rule on a measure is bounded; a plain one is not", () => {
    expect(isGroupBoundedChart(topProduct.query)).toBe(true);
    expect(isGroupBoundedChart({ measures: [COUNT], offset: 5 })).toBe(true);
    expect(
      isGroupBoundedChart({
        measures: [COUNT],
        filters: [{ or: [{ member: COUNT, operator: "gt", values: ["1"] }] }],
      })
    ).toBe(true);
    expect(isGroupBoundedChart({ measures: [COUNT], dimensions: [PRODUCT] })).toBe(false);
  });

  test("top-N: a filter on the grouped field lists only the groups the chart shows", () => {
    const merged = buildFilterValueQueries({ ...base, filter: PRODUCT_LIST, charts: [topProduct] });
    expect(merged).toEqual([]);
    expect(runBounded(records, { ...base, filter: PRODUCT_LIST, charts: [topProduct] })).toEqual(["Alpha"]);
  });

  test("top-N: a filter on another field lists only values within the shown groups", () => {
    expect(runBounded(records, { ...base, filter: ACCOUNT_FILTER, charts: [topProduct] }).sort()).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
  });

  test("HAVING: only values within groups whose measure passes the rule", () => {
    const busyRegions: TFilterValueChart = {
      datasetId: "ds_a",
      query: {
        measures: [COUNT],
        dimensions: [REGION],
        filters: [{ member: COUNT, operator: "gt", values: ["1"] }],
      },
    };
    // North has 2 records, South 2: both pass "> 1". With "> 2" neither does, so nothing is listed.
    expect(runBounded(records, { ...base, filter: ACCOUNT_FILTER, charts: [busyRegions] }).sort()).toEqual([
      "a1",
      "a2",
      "a3",
      "b1",
    ]);
    const none = {
      ...busyRegions,
      query: { ...busyRegions.query, filters: [{ member: COUNT, operator: "gt", values: ["2"] }] },
    };
    expect(runBounded(records, { ...base, filter: ACCOUNT_FILTER, charts: [none] })).toEqual([]);
  });

  test("lists nothing from a bounded chart with no dimensions: its measure rule bounds no group", () => {
    // A big number of the count with a HAVING-style rule. Its one row passes "> 1", but that holds for the
    // aggregate only; a pick of any single account would leave one record, which the rule hides.
    const busyTotal: TFilterValueChart = {
      datasetId: "ds_a",
      query: { measures: [COUNT], filters: [{ member: COUNT, operator: "gt", values: ["1"] }] },
    };
    expect(isGroupBoundedChart(busyTotal.query)).toBe(true);
    expect(buildFilterValueQueries({ ...base, filter: ACCOUNT_FILTER, charts: [busyTotal] })).toEqual([]);
    expect(runBounded(records, { ...base, filter: ACCOUNT_FILTER, charts: [busyTotal] })).toEqual([]);
  });

  test("searches the rows of a grouped field case-insensitively", () => {
    const top2 = { ...topProduct, query: { ...topProduct.query, limit: 2 } };
    expect(runBounded(records, { ...base, filter: PRODUCT_LIST, charts: [top2], search: "BET" })).toEqual([
      "Beta",
    ]);
  });

  test("lists nothing from a chart it cannot bound: grouped by time, or more groups than the cap", () => {
    const byMonth: TFilterValueChart = {
      datasetId: "ds_a",
      query: {
        measures: [COUNT],
        timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month" }],
        limit: 3,
      },
    };
    expect(runBounded(records, { ...base, filter: ACCOUNT_FILTER, charts: [byMonth] })).toEqual([]);

    const many = Array.from({ length: FILTER_VALUE_GROUP_LIMIT + 1 }, (_, i) =>
      record({ [ACCOUNT]: `x${i}`, [REGION]: `r${i}` })
    );
    const allRegions: TFilterValueChart = {
      datasetId: "ds_a",
      query: { measures: [COUNT], dimensions: [REGION], limit: FILTER_VALUE_GROUP_LIMIT + 1 },
    };
    expect(runBounded(many, { ...base, filter: ACCOUNT_FILTER, charts: [allRegions] })).toEqual([]);
    const atCap = { ...allRegions, query: { ...allRegions.query, limit: FILTER_VALUE_GROUP_LIMIT } };
    expect(runBounded(many, { ...base, filter: ACCOUNT_FILTER, charts: [atCap] })).toHaveLength(
      FILTER_VALUE_GROUP_LIMIT
    );
  });

  test("a bounded chart's own query carries the other picks and the dashboard date", () => {
    const [group] = buildBoundedChartQueries({
      ...base,
      filter: ACCOUNT_FILTER,
      charts: [topProduct],
      picks: { [REGION_FILTER.id]: ["North"] },
      dateFilter: { type: "custom", range: ["2026-10-01", "2026-10-31"] },
    });
    expect(group.query.limit).toBe(1);
    expect(group.query.filters).toEqual(
      expect.arrayContaining([{ member: REGION, operator: "equals", values: ["North"] }])
    );
    expect(JSON.stringify(group.query)).toContain("2026-10-01");
  });

  test("leaves out a dataset missing the field, and a chart missing another picked field", () => {
    expect(
      buildBoundedChartQueries({
        ...base,
        filter: ACCOUNT_FILTER,
        charts: [topProduct],
        datasetHasField: (_ds, field) => field !== ACCOUNT,
      })
    ).toEqual([]);
    expect(
      buildBoundedChartQueries({
        ...base,
        filter: ACCOUNT_FILTER,
        charts: [topProduct],
        picks: { [CHANNEL_FILTER.id]: ["web"] },
        datasetHasField: (_ds, field) => field !== CHANNEL,
      })
    ).toEqual([]);
  });
});

describe("answer rules in the merged value queries", () => {
  const ANSWER = "FeedbackRecords.answer";
  const answerRules = (question: string, count: number): TCubeFilter[] =>
    Array.from({ length: count }, (_, index) => ({
      member: ANSWER,
      operator: "equals",
      values: [`${question}:opt_${index}`],
    }));
  const countAnswers = (filters: unknown): number =>
    JSON.stringify(filters).split(`"member":"${ANSWER}"`).length - 1;
  const input = (charts: TFilterValueChart[]) => ({
    filter: ACCOUNT_FILTER,
    filters: FILTERS,
    charts,
    picks: {},
    dateFilter: null,
    clock: CLOCK,
    datasetHasField: everyField,
  });

  test("no query carries more than MAX_ANSWER_RULES: charts are split across queries instead", () => {
    const charts = [
      chart("ds_a", answerRules("q1", 2)),
      chart("ds_a", answerRules("q2", 2)),
      chart("ds_a", answerRules("q3", 2)),
    ];

    const queries = buildFilterValueQueries(input(charts));

    expect(queries).toHaveLength(2);
    for (const { query } of queries) expect(countAnswers(query.filters)).toBeLessThanOrEqual(5);
    expect(queries.reduce((sum, { query }) => sum + countAnswers(query.filters), 0)).toBe(6);
  });

  test("a chart over the cap on its own is left out: it cannot run, so it shows no value", () => {
    const queries = buildFilterValueQueries(
      input([chart("ds_a", answerRules("q1", 6)), chart("ds_a", [{ member: PRODUCT, operator: "set" }])])
    );

    expect(queries).toHaveLength(1);
    expect(countAnswers(queries[0].query.filters)).toBe(0);
  });

  test("charts within the cap together stay one query", () => {
    const queries = buildFilterValueQueries(
      input([chart("ds_a", answerRules("q1", 2)), chart("ds_a", answerRules("q2", 3))])
    );

    expect(queries).toHaveLength(1);
    expect(countAnswers(queries[0].query.filters)).toBe(5);
  });
});

describe("filter conditions in the value queries", () => {
  /** `count` conditions on the product field, distinct per `tag` so charts never share a branch. */
  const conditions = (tag: string, count: number): TCubeFilter[] =>
    Array.from({ length: count }, (_, index) => ({
      member: PRODUCT,
      operator: "notEquals",
      values: [`${tag}_${index}`],
    }));
  const input = (charts: TFilterValueChart[], picks: TDashboardFilterPicks = {}) => ({
    filter: ACCOUNT_FILTER,
    filters: FILTERS,
    charts,
    picks,
    dateFilter: null,
    clock: CLOCK,
    datasetHasField: everyField,
  });
  const branchesOf = (queries: ReturnType<typeof buildFilterValueQueries>): string[] =>
    queries.flatMap(({ query }) => JSON.stringify(query.filters).match(/chart\d+_0"/g) ?? []);

  test("no query holds more than MAX_FILTER_CONDITIONS: 250 charts of 10 conditions split across queries, none lost", () => {
    const charts = Array.from({ length: 250 }, (_, index) => chart("ds_a", conditions(`chart${index}`, 10)));

    const queries = buildFilterValueQueries(input(charts, { [REGION_FILTER.id]: ["North"] }));

    // 10 per chart, and 1 pick + 1 value rule per query: two charts per query.
    expect(queries).toHaveLength(125);
    for (const { query } of queries) {
      expect(countFilterConditions(query.filters)).toBeLessThanOrEqual(MAX_FILTER_CONDITIONS);
      expect(validateChartQuery(query).ok).toBe(true);
    }
    expect(new Set(branchesOf(queries)).size).toBe(250);
  });

  test("the picks and the search spend the budget before the charts do", () => {
    const charts = [chart("ds_a", conditions("chart1", 11)), chart("ds_a", conditions("chart2", 11))];

    // 22 + set = 23: one query.
    expect(buildFilterValueQueries(input(charts))).toHaveLength(1);
    // 22 + set + contains + one pick = 25: still one.
    expect(
      buildFilterValueQueries({ ...input(charts, { [REGION_FILTER.id]: ["North"] }), search: "acme" })
    ).toHaveLength(1);
    // A second pick makes 26: the charts split.
    expect(
      buildFilterValueQueries({
        ...input(charts, { [REGION_FILTER.id]: ["North"], [CHANNEL_FILTER.id]: ["web"] }),
        search: "acme",
      })
    ).toHaveLength(2);
  });

  test("a chart that cannot fit one query on its own is left out, the others still listed", () => {
    const queries = buildFilterValueQueries(
      input([
        chart("ds_a", conditions("chart1", MAX_FILTER_CONDITIONS)),
        chart("ds_a", conditions("chart2", 3)),
      ])
    );

    expect(queries).toHaveLength(1);
    expect(branchesOf(queries)).toEqual(['chart2_0"']);
  });

  test("a bounded chart whose saved filters and the picks pass MAX_FILTER_CONDITIONS together is left out", () => {
    const bounded = (count: number): TFilterValueChart => ({
      datasetId: "ds_a",
      query: {
        measures: ["FeedbackRecords.count"],
        dimensions: [PRODUCT],
        limit: 5,
        filters: conditions("c", count),
      },
    });
    const picks = { [REGION_FILTER.id]: ["North"] };

    expect(buildBoundedChartQueries(input([bounded(MAX_FILTER_CONDITIONS - 1)], picks))).toHaveLength(1);
    expect(buildBoundedChartQueries(input([bounded(MAX_FILTER_CONDITIONS)], picks))).toEqual([]);
  });
});

describe("values shown by a label (an answer's option)", () => {
  const OPTION = "FeedbackRecords.valueId";
  const OPTION_FILTER = filter("5", OPTION, "Value (Option)");
  const LABELS = { late: "Late", ontime: "On time", other: "Other" };
  const records = [
    record({ [OPTION]: "late" }),
    record({ [OPTION]: "ontime" }),
    record({ [OPTION]: "other" }),
  ];
  const base = {
    filter: OPTION_FILTER,
    filters: [OPTION_FILTER],
    charts: [chart("ds_a")],
    picks: {},
    dateFilter: null,
    clock: CLOCK,
    datasetHasField: everyField,
  };

  test("the values whose label holds a search, ignoring case and spaces around it", () => {
    expect(valuesWhoseLabelMatches(LABELS, " TIME ")).toEqual(["ontime"]);
    expect(valuesWhoseLabelMatches(LABELS, "")).toEqual([]);
    expect(valuesWhoseLabelMatches(LABELS, undefined)).toEqual([]);
  });

  test("at most MAX_FILTER_VALUES values, so they fit one condition", () => {
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`id${i}`, `Option ${i}`]));
    expect(valuesWhoseLabelMatches(many, "option")).toHaveLength(100);
  });

  test("a search finds a value by its label as well as by its own text", () => {
    const search = "on t";
    const searchIds = valuesWhoseLabelMatches(LABELS, search);
    const { values } = runValues(records, { ...base, search, searchIds });
    expect(values.map((v) => v.value)).toEqual(["ontime"]);
    // Without the labels, "on t" names no stored value.
    expect(runValues(records, { ...base, search }).values).toEqual([]);
    // Its own text still finds it.
    expect(runValues(records, { ...base, search: "lat", searchIds: [] }).values).toEqual([{ value: "late" }]);
  });

  test("the label search costs one more condition, counted in the budget", () => {
    const [query] = buildFilterValueQueries({ ...base, search: "on t", searchIds: ["ontime"] });
    expect(countFilterConditions(query.query.filters)).toBe(3);
    expect(validateChartQuery(query.query).ok).toBe(true);
  });

  test("a chart bounded by its own groups finds a value by its label too", () => {
    const top: TFilterValueChart = {
      datasetId: "ds_a",
      query: { measures: ["FeedbackRecords.count"], dimensions: [OPTION], limit: 5 },
    };
    const [group] = buildBoundedChartQueries({ ...base, charts: [top] });
    const rows = [{ [OPTION]: "late" }, { [OPTION]: "ontime" }];
    expect(
      resolveBoundedChartValues({ filter: OPTION_FILTER, group, rows, search: "on t", searchIds: ["ontime"] })
    ).toEqual({ type: "values", values: ["ontime"] });
    expect(resolveBoundedChartValues({ filter: OPTION_FILTER, group, rows, search: "on t" })).toEqual({
      type: "values",
      values: [],
    });
  });

  test("each listed value carries its label, in label order; one without a label keeps its text", () => {
    const list = { values: [{ value: "late" }, { value: "ontime" }, { value: "b-unknown" }], hasMore: true };
    expect(withValueLabels(list, LABELS)).toEqual({
      values: [
        { value: "b-unknown" },
        { value: "late", label: "Late" },
        { value: "ontime", label: "On time" },
      ],
      hasMore: true,
    });
    expect(withValueLabels(list, {})).toBe(list);
  });

  test("a label is never taken from the object prototype", () => {
    const list = { values: [{ value: "constructor" }], hasMore: false };
    expect(withValueLabels(list, LABELS).values).toEqual([{ value: "constructor" }]);
  });
});
