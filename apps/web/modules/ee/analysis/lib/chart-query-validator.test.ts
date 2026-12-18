import { describe, expect, test } from "vitest";
import { MAX_ANSWER_RULES } from "./answer-filter";
import {
  MAX_FIELDS,
  MAX_FILTER_CONDITIONS,
  MAX_FILTER_VALUES,
  MAX_FILTER_VALUE_LENGTH,
  MAX_LIMIT,
  MAX_MEASURES,
  MAX_OFFSET,
  MAX_ORDER_ENTRIES,
  MAX_TOPIC_FILTER_VALUE_LENGTH,
  checkTimeBucketLimit,
  countFilterConditions,
  legacyRangeBounds,
  parseQueryDateRange,
  parseRequestedDateRange,
  validateChartQuery,
} from "./chart-query-validator";
import type { TDatasetChartFields } from "./field-catalog";

const COUNT = "FeedbackRecords.count";
const NPS = "FeedbackRecords.npsScore";
const SOURCE = "FeedbackRecords.sourceName";
const COLLECTED_AT = "FeedbackRecords.collectedAt";

const condition = (member = SOURCE, operator = "equals", values: string[] | undefined = ["web"]) => ({
  member,
  operator,
  ...(values ? { values } : {}),
});

const issuesOf = (input: unknown) => {
  const result = validateChartQuery(input);
  if (result.ok) throw new Error("expected the query to be refused");
  return result.issues;
};

const namesOf = (input: unknown) => issuesOf(input).map((issue) => issue.name);

describe("validateChartQuery", () => {
  test("accepts what the chart builder writes and returns it unchanged", () => {
    const query = {
      measures: [NPS, COUNT],
      dimensions: [SOURCE],
      timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange: "last 6 months" }],
      filters: [{ or: [{ and: [condition(), condition("FeedbackRecords.npsScore", "gte", ["9"])] }] }],
      order: [[NPS, "desc"]],
      limit: 100,
      offset: 0,
    };

    expect(validateChartQuery(query)).toEqual({ ok: true, query });
  });

  test("accepts an order object and a custom calendar-date range", () => {
    const query = {
      measures: [COUNT],
      timeDimensions: [{ dimension: COLLECTED_AT, dateRange: ["2026-01-01", "2026-01-31"] }],
      order: { [COUNT]: "asc" },
    };
    expect(validateChartQuery(query)).toEqual({ ok: true, query });
  });

  test("turns an all-time range into no range, which is what all time means to Cube", () => {
    expect(
      validateChartQuery({
        measures: [COUNT],
        timeDimensions: [{ dimension: COLLECTED_AT, dateRange: "all-time" }],
      })
    ).toEqual({ ok: true, query: { measures: [COUNT], timeDimensions: [{ dimension: COLLECTED_AT }] } });
  });

  describe("the field catalog", () => {
    test("refuses a field it does not list, hidden members included", () => {
      for (const member of [
        "FeedbackRecords.tenantId",
        "FeedbackRecords.id",
        "FeedbackRecords.sourceNameNormalized",
        "Other.count",
      ]) {
        expect(issuesOf({ measures: [COUNT], dimensions: [member] })).toEqual([
          expect.objectContaining({ name: "query.dimensions[0]", code: "invalid_reference" }),
        ]);
      }
    });

    test("refuses a field where its kind does not belong", () => {
      expect(namesOf({ measures: [SOURCE] })).toEqual(["query.measures[0]"]);
      expect(namesOf({ dimensions: [COUNT] })).toEqual(["query.dimensions[0]"]);
      expect(namesOf({ measures: [COUNT], timeDimensions: [{ dimension: SOURCE }] })).toEqual([
        "query.timeDimensions[0].dimension",
      ]);
    });

    test("checks filter and order members too, without echoing the value", () => {
      const issues = issuesOf({
        measures: [COUNT],
        filters: [condition("FeedbackRecords.secret")],
        order: [["FeedbackRecords.secret", "asc"]],
      });
      expect(issues.map((issue) => issue.name)).toEqual(["query.filters[0].member", "query.order[0]"]);
      expect(JSON.stringify(issues)).not.toContain("secret");
    });
  });

  describe("Cube options the app never uses", () => {
    test("an unknown key named like an Object.prototype member still gets a reason", () => {
      expect(issuesOf({ measures: [COUNT], constructor: 1, toString: 1 })).toEqual([
        { name: "query.constructor", reason: "Unsupported field 'constructor'.", code: "unsupported_field" },
        { name: "query.toString", reason: "Unsupported field 'toString'.", code: "unsupported_field" },
      ]);
    });

    test.each(["ungrouped", "segments", "renewQuery", "joinHints", "total", "timezone"])(
      "refuses %s",
      (option) => {
        expect(issuesOf({ measures: [COUNT], [option]: true })).toEqual([
          expect.objectContaining({ name: `query.${option}`, code: "unsupported_field" }),
        ]);
      }
    );

    test("names the organization's time zone when refusing a timezone", () => {
      expect(issuesOf({ measures: [COUNT], timezone: "Europe/Berlin" })[0].reason).toMatch(
        /organization's display time zone/
      );
    });

    test("refuses compareDateRange and any other unknown key, at the top level or on a time dimension", () => {
      expect(
        namesOf({
          measures: [COUNT],
          extra: 1,
          timeDimensions: [{ dimension: COLLECTED_AT, compareDateRange: ["today", "yesterday"] }],
        })
      ).toEqual(["query.extra", "query.timeDimensions[0].compareDateRange"]);
    });
  });

  describe("bounds", () => {
    const measures = (count: number) => Array.from({ length: count }, () => COUNT);

    test("caps measures and fields", () => {
      expect(validateChartQuery({ measures: measures(MAX_MEASURES) }).ok).toBe(true);
      expect(namesOf({ measures: measures(MAX_MEASURES + 1) })).toContain("query.measures");
      expect(
        namesOf({
          measures: measures(MAX_MEASURES),
          dimensions: Array.from({ length: 5 }, () => SOURCE),
          timeDimensions: [{ dimension: COLLECTED_AT }],
        })
      ).toEqual(["query"]);
      expect(MAX_MEASURES + 5 + 1).toBeGreaterThan(MAX_FIELDS);
    });

    test("needs at least one field", () => {
      expect(namesOf({})).toEqual(["query"]);
      expect(namesOf({ filters: [condition()] })).toEqual(["query"]);
    });

    test("caps the filter conditions across every group", () => {
      const conditions = (count: number) => Array.from({ length: count }, () => condition());

      expect(validateChartQuery({ measures: [COUNT], filters: conditions(MAX_FILTER_CONDITIONS) }).ok).toBe(
        true
      );
      expect(namesOf({ measures: [COUNT], filters: conditions(MAX_FILTER_CONDITIONS + 1) })).toEqual([
        "query.filters",
      ]);
      expect(
        namesOf({
          measures: [COUNT],
          filters: [{ and: conditions(MAX_FILTER_CONDITIONS) }, condition()],
        })
      ).toEqual(["query.filters"]);
    });

    test("countFilterConditions counts as the cap does: conditions through every group, groups none", () => {
      const conditions = (count: number) => Array.from({ length: count }, () => condition());
      const atCap = [{ or: [{ and: conditions(10) }, ...conditions(5)] }, ...conditions(10)];
      const overCap = [...atCap, condition()];

      expect(countFilterConditions(atCap)).toBe(MAX_FILTER_CONDITIONS);
      expect(validateChartQuery({ measures: [COUNT], filters: atCap }).ok).toBe(true);
      expect(countFilterConditions(overCap)).toBe(MAX_FILTER_CONDITIONS + 1);
      expect(namesOf({ measures: [COUNT], filters: overCap })).toEqual(["query.filters"]);
      expect(countFilterConditions(undefined)).toBe(0);
    });

    test("allows a group inside a group, and no deeper", () => {
      const nested = { or: [{ and: [condition()] }] };
      expect(validateChartQuery({ measures: [COUNT], filters: [nested] }).ok).toBe(true);
      expect(namesOf({ measures: [COUNT], filters: [{ or: [{ and: [{ or: [condition()] }] }] }] })).toEqual([
        "query.filters[0].or[0].and[0]",
      ]);
    });

    test("refuses a malformed group", () => {
      expect(namesOf({ measures: [COUNT], filters: [{ and: [] }] })).toEqual(["query.filters[0].and"]);
      expect(namesOf({ measures: [COUNT], filters: [{ and: [condition()], or: [condition()] }] })).toEqual([
        "query.filters[0]",
      ]);
    });

    test("caps the values of a condition and their length", () => {
      expect(
        namesOf({
          measures: [COUNT],
          filters: [condition(SOURCE, "equals", Array(MAX_FILTER_VALUES + 1).fill("a"))],
        })
      ).toEqual(["query.filters[0].values"]);
      expect(
        namesOf({
          measures: [COUNT],
          filters: [condition(SOURCE, "equals", ["a".repeat(MAX_FILTER_VALUE_LENGTH + 1)])],
        })
      ).toEqual(["query.filters[0].values[0]"]);
    });

    test("checks the operator against the field's type and the values against the operator", () => {
      expect(namesOf({ measures: [COUNT], filters: [condition(NPS, "contains", ["1"])] })).toEqual([
        "query.filters[0].operator",
      ]);
      expect(namesOf({ measures: [COUNT], filters: [condition(SOURCE, "inDateRange", ["x"])] })).toEqual([
        "query.filters[0].operator",
      ]);
      expect(namesOf({ measures: [COUNT], filters: [condition(SOURCE, "equals", [])] })).toEqual([
        "query.filters[0].values",
      ]);
      expect(namesOf({ measures: [COUNT], filters: [condition(SOURCE, "set", ["x"])] })).toEqual([
        "query.filters[0].values",
      ]);
      expect(
        validateChartQuery({ measures: [COUNT], filters: [{ member: SOURCE, operator: "notSet" }] }).ok
      ).toBe(true);
    });

    test("caps order, limit and offset", () => {
      expect(
        namesOf({ measures: [COUNT], order: Array(MAX_ORDER_ENTRIES + 1).fill([COUNT, "asc"]) })
      ).toEqual(["query.order"]);
      expect(namesOf({ measures: [COUNT], order: [[COUNT, "sideways"]] })).toEqual(["query.order[0]"]);
      expect(namesOf({ measures: [COUNT], limit: MAX_LIMIT + 1 })).toEqual(["query.limit"]);
      expect(namesOf({ measures: [COUNT], limit: 0 })).toEqual(["query.limit"]);
      expect(namesOf({ measures: [COUNT], limit: 1.5 })).toEqual(["query.limit"]);
      expect(namesOf({ measures: [COUNT], offset: MAX_OFFSET + 1 })).toEqual(["query.offset"]);
      expect(validateChartQuery({ measures: [COUNT], limit: MAX_LIMIT, offset: MAX_OFFSET }).ok).toBe(true);
    });

    test("refuses an explicit range wider than the time-bucket limit, naming the fix (ENG-6603)", () => {
      const hourly = (dateRange: [string, string]) => ({
        measures: [COUNT],
        timeDimensions: [{ dimension: COLLECTED_AT, granularity: "hour", dateRange }],
      });

      // 1 Jan 2026 to 22 Feb 2027 is 418 days, 10,032 hours; one day less is 10,008. The limit is 10,000.
      expect(issuesOf(hourly(["2026-01-01", "2027-02-22"]))).toEqual([
        {
          name: "query.timeDimensions[0].dateRange",
          reason:
            "Spans 10032 hour buckets; at most 10000 are allowed. Use a coarser granularity or a shorter date range.",
          code: "limit_exceeded",
        },
      ]);
      expect(validateChartQuery(hourly(["2026-01-01", "2027-02-15"])).ok).toBe(true);
      expect(namesOf(hourly(["0100-01-01", "9999-12-31"]))).toEqual(["query.timeDimensions[0].dateRange"]);
    });

    test("limits only a chart grouped by time alone: any other grouping returns real rows only", () => {
      const wide = { dimension: COLLECTED_AT, granularity: "hour", dateRange: ["2020-01-01", "2026-12-31"] };

      expect(validateChartQuery({ measures: [COUNT], dimensions: [SOURCE], timeDimensions: [wide] }).ok).toBe(
        true
      );
      expect(
        validateChartQuery({
          measures: [COUNT],
          timeDimensions: [wide, { dimension: COLLECTED_AT, granularity: "day" }],
        }).ok
      ).toBe(true);
      expect(
        validateChartQuery({ measures: [COUNT], timeDimensions: [wide] }, { timeBuckets: false }).ok
      ).toBe(true);
    });

    test("leaves wide ranges alone where nothing fills buckets: a coarse granularity, none, or a preset", () => {
      const query = (timeDimension: Record<string, unknown>) => ({
        measures: [COUNT],
        timeDimensions: [{ dimension: COLLECTED_AT, ...timeDimension }],
      });

      expect(
        validateChartQuery(query({ granularity: "day", dateRange: ["2000-01-01", "2026-12-31"] })).ok
      ).toBe(true);
      expect(validateChartQuery(query({ dateRange: ["0100-01-01", "9999-12-31"] })).ok).toBe(true);
      expect(validateChartQuery(query({ granularity: "hour", dateRange: "last year" })).ok).toBe(true);
    });

    test("refuses a granularity the app does not offer", () => {
      expect(
        namesOf({ measures: [COUNT], timeDimensions: [{ dimension: COLLECTED_AT, granularity: "second" }] })
      ).toEqual(["query.timeDimensions[0].granularity"]);
    });
  });

  test("refuses anything that is not an object", () => {
    for (const input of [null, [], "measures", 3]) expect(namesOf(input)).toEqual(["query"]);
  });
});

describe("parseQueryDateRange", () => {
  test("takes the app's presets, all-time and real calendar-date pairs", () => {
    expect(parseQueryDateRange("last 7 days")).toEqual({ ok: true, dateRange: "last 7 days" });
    expect(parseQueryDateRange("all-time")).toEqual({ ok: true, dateRange: undefined });
    expect(parseQueryDateRange(["2026-02-01", "2026-02-28"])).toEqual({
      ok: true,
      dateRange: ["2026-02-01", "2026-02-28"],
    });
  });

  test.each([
    ["a Cube expression", "from 7 days ago to now"],
    ["a preset in other casing", "Last 7 Days"],
    ["an impossible date", ["2026-02-01", "2026-02-30"]],
    ["a reversed range", ["2026-03-01", "2026-02-01"]],
    ["timestamps", ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"]],
    ["one date", ["2026-01-01"]],
    ["a number", 7],
  ])("refuses %s", (_label, value) => {
    expect(parseQueryDateRange(value)).toEqual({ ok: false });
  });
});

describe("parseRequestedDateRange", () => {
  test("reads a preset, all-time or a from/to pair as the dashboard date filter does", () => {
    expect(parseRequestedDateRange(undefined)).toEqual({ ok: true, filter: null });
    expect(parseRequestedDateRange("this month")).toEqual({
      ok: true,
      filter: { type: "preset", value: "this month" },
    });
    expect(parseRequestedDateRange("all-time")).toEqual({ ok: true, filter: { type: "all-time" } });
    expect(parseRequestedDateRange({ from: "2026-01-01", to: "2026-01-07" })).toEqual({
      ok: true,
      filter: { type: "custom", range: ["2026-01-01", "2026-01-07"] },
    });
  });

  test.each([
    ["an unknown preset", "last 8 days", "dateRange"],
    ["a reversed pair", { from: "2026-02-01", to: "2026-01-01" }, "dateRange.from"],
    [
      "a pair with a time zone",
      { from: "2026-01-01", to: "2026-01-07", timezone: "UTC" },
      "dateRange.timezone",
    ],
    ["a tuple", ["2026-01-01", "2026-01-07"], "dateRange"],
    ["a pair missing its end", { from: "2026-01-01" }, "dateRange.to"],
    ["an impossible date", { from: "2026-02-30", to: "2026-03-01" }, "dateRange.from"],
  ])("refuses %s, naming the part at fault", (_label, value, name) => {
    const parsed = parseRequestedDateRange(value);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? [] : parsed.issues.map((issue) => issue.name)).toEqual([name]);
  });

  test("names the data route's own query parameters, and each bad date on its own", () => {
    const names = { dateRange: "dateRange", from: "from", to: "to" };
    expect(parseRequestedDateRange({ from: "yesterday", to: "2026-13-01" }, names)).toEqual({
      ok: false,
      issues: [
        { name: "from", reason: "Must be an ISO calendar date (YYYY-MM-DD)." },
        { name: "to", reason: "Must be an ISO calendar date (YYYY-MM-DD)." },
      ],
    });
    expect(parseRequestedDateRange({ from: "2026-01-01", to: "2026-01-07", timezone: "UTC" })).toEqual({
      ok: false,
      issues: [
        { name: "dateRange.timezone", reason: expect.stringContaining("time zone cannot be supplied") },
      ],
    });
    // In a body's dateRange object, even a nested dateRange is just a stray key.
    expect(parseRequestedDateRange({ dateRange: "today", from: "2026-01-01", to: "2026-01-02" })).toEqual({
      ok: false,
      issues: [{ name: "dateRange.dateRange", reason: "Not part of a date range: send from and to." }],
    });
    expect(parseRequestedDateRange({ dateRange: "this month", from: "2026-01-01" }, names)).toEqual({
      ok: false,
      issues: [{ name: "dateRange", reason: "Send either a date preset or from and to, not both." }],
    });
  });
});

describe("legacyRangeBounds", () => {
  const now = new Date("2026-10-27T12:00:00.000Z");

  test("measures a relative range back from now, in the units it names", () => {
    expect(legacyRangeBounds("last 3 months", now)).toEqual(["2026-07-27T12:00:00.000Z", now.toISOString()]);
    expect(legacyRangeBounds("from 2 weeks ago to now", now)).toEqual([
      "2026-10-13T12:00:00.000Z",
      now.toISOString(),
    ]);
    expect(legacyRangeBounds("Last 999 years", now)?.[0]).toBe("1027-10-27T12:00:00.000Z");
  });

  test("leaves a bounded or unknown range alone", () => {
    for (const range of ["today", "this month", "last quarter", "since forever"]) {
      expect(legacyRangeBounds(range, now)).toBeNull();
    }
  });

  test("holds a relative range to the time-bucket limit like the same dates written out", () => {
    const byHour = (dateRange: string) => ({
      measures: ["FeedbackRecords.count"],
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "hour" as const, dateRange }],
    });
    expect(checkTimeBucketLimit(byHour("last 999 years"), () => "dateRange")).toMatchObject({
      name: "dateRange",
      code: "limit_exceeded",
    });
    expect(checkTimeBucketLimit(byHour("last 3 months"), () => "dateRange")).toBeNull();
  });
});

describe("legacy relative date ranges", () => {
  const withRange = (dateRange: string) => ({
    measures: ["FeedbackRecords.count"],
    timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "week", dateRange }],
  });

  test.each(["last 3 months", "Last 12 weeks", "this week", "from 7 days ago to now"])(
    "reads %s on a saved chart, but refuses it as new input",
    (dateRange) => {
      expect(validateChartQuery(withRange(dateRange), { legacyDateRanges: true }).ok).toBe(true);
      expect(validateChartQuery(withRange(dateRange)).ok).toBe(false);
    }
  );

  test("accepts only the listed relative ranges when given a set, and a preset regardless", () => {
    const kept = new Set(["last 3 months"]);
    expect(validateChartQuery(withRange("last 3 months"), { legacyDateRanges: kept }).ok).toBe(true);
    expect(validateChartQuery(withRange("last 4 months"), { legacyDateRanges: kept }).ok).toBe(false);
    expect(validateChartQuery(withRange("last 7 days"), { legacyDateRanges: kept }).ok).toBe(true);
    // A set entry still has to be a range Cube reads itself.
    expect(
      validateChartQuery(withRange("since forever"), { legacyDateRanges: new Set(["since forever"]) }).ok
    ).toBe(false);
  });

  test.each(["last 9999 days", "next 3 months", "last 3 months; drop", "since forever"])(
    "refuses %s even on a saved chart",
    (dateRange) => {
      expect(validateChartQuery(withRange(dateRange), { legacyDateRanges: true }).ok).toBe(false);
    }
  );
});

describe("validateChartQuery: a dataset's embedded data and answer filters (ENG-6893, ENG-6894)", () => {
  const ANSWER = "FeedbackRecords.answer";
  const PLAN = "FeedbackRecords.ed_plan_64879f7d";
  const OTHER_DATASET_KEY = "FeedbackRecords.ed_region_0a1b2c3d";
  const dataset = {
    embeddedFields: [{ name: PLAN, key: "plan" }],
    answerQuestions: [
      { id: "q_delivery", label: "Delivery", kind: "choice" as const, options: [] },
      { id: "q_feat", label: "Features", kind: "multi" as const, options: [] },
      { id: "q_nps", label: "NPS", kind: "number" as const, options: [] },
    ],
  };
  const issuesFor = (query: unknown, options: Parameters<typeof validateChartQuery>[1]) => {
    const result = validateChartQuery(query, options);
    return result.ok ? [] : result.issues;
  };

  test("accepts the dataset's embedded field as a dimension, a filter and an order", () => {
    const query = {
      measures: [COUNT],
      dimensions: [PLAN],
      filters: [condition(PLAN, "equals", ["Pro"]), condition(PLAN, "contains", ["Pr"])],
      order: [[PLAN, "asc"]],
    };

    expect(validateChartQuery(query, { dataset })).toEqual({ ok: true, query });
  });

  test("accepts the numeric twin of the dataset's embedded field in a filter only, compared as a number", () => {
    const TWIN = "FeedbackRecords.edn_plan_64879f7d";
    const query = {
      measures: [COUNT],
      filters: [condition(TWIN, "gt", ["10"]), condition(TWIN, "lte", ["20"])],
    };
    expect(validateChartQuery(query, { dataset })).toEqual({ ok: true, query });
    expect(issuesFor({ measures: [COUNT], dimensions: [TWIN] }, { dataset })).toEqual([
      expect.objectContaining({ name: "query.dimensions[0]", code: "invalid_reference" }),
    ]);
    expect(
      issuesFor({ measures: [COUNT], filters: [condition(TWIN, "contains", ["1"])] }, { dataset })
    ).not.toEqual([]);
    // Only a key of the dataset has a twin.
    expect(
      issuesFor(
        { measures: [COUNT], filters: [condition("FeedbackRecords.edn_region_0a1b2c3d", "gt", ["1"])] },
        { dataset }
      )
    ).toEqual([expect.objectContaining({ name: "query.filters[0].member", code: "invalid_reference" })]);
  });

  test("refuses an embedded field of another dataset, and any embedded field without a dataset", () => {
    expect(issuesFor({ measures: [COUNT], dimensions: [OTHER_DATASET_KEY] }, { dataset })).toEqual([
      expect.objectContaining({ name: "query.dimensions[0]", code: "invalid_reference" }),
    ]);
    expect(issuesFor({ measures: [COUNT], dimensions: [PLAN] }, {})).toEqual([
      expect.objectContaining({ name: "query.dimensions[0]", code: "invalid_reference" }),
    ]);
  });

  test("accepts answer rules naming the dataset's questions, nested in groups", () => {
    const query = {
      measures: [NPS],
      filters: [
        condition("FeedbackRecords.fieldType", "equals", ["nps"]),
        {
          or: [
            condition(ANSWER, "equals", ["q_delivery:opt_late", "q_delivery:opt_early"]),
            condition(ANSWER, "notEquals", ["q_nps:0"]),
            condition(ANSWER, "equals", ["q_feat:opt_a"]),
          ],
        },
      ],
    };

    expect(validateChartQuery(query, { dataset })).toEqual({ ok: true, query });
  });

  test("refuses an answer rule when the dataset's questions are not loaded, never checking its shape alone", () => {
    const query = { measures: [COUNT], filters: [condition(ANSWER, "notEquals", ["q_unknown:x"])] };

    expect(issuesFor(query, {})).toEqual([
      expect.objectContaining({ name: "query.filters[0].values", code: "invalid_reference" }),
    ]);
    expect(issuesFor(query, { dataset: { embeddedFields: [] } })).toEqual([
      expect.objectContaining({ name: "query.filters[0].values", code: "invalid_reference" }),
    ]);
  });

  test.each([
    ["an unknown question", condition(ANSWER, "equals", ["q_gone:x"]), "query.filters[0].values"],
    [
      "two questions in one rule",
      condition(ANSWER, "equals", ["q_delivery:a", "q_nps:9"]),
      "query.filters[0].values",
    ],
    [
      "multi-select 'does not contain'",
      condition(ANSWER, "notEquals", ["q_feat:opt_a"]),
      "query.filters[0].values",
    ],
    ["a word on a number question", condition(ANSWER, "equals", ["q_nps:high"]), "query.filters[0].values"],
    [
      "an operator the answer filter does not take",
      condition(ANSWER, "contains", ["q_delivery:x"]),
      "query.filters[0].operator",
    ],
  ])("refuses %s", (_label, filter, name) => {
    expect(issuesFor({ measures: [COUNT], filters: [filter] }, { dataset })).toEqual([
      expect.objectContaining({ name }),
    ]);
  });

  test("refuses the answer filter anywhere but a filter", () => {
    expect(issuesFor({ measures: [COUNT], dimensions: [ANSWER] }, { dataset })).toEqual([
      expect.objectContaining({ name: "query.dimensions[0]", reason: "Can only be used in a filter." }),
    ]);
    expect(issuesFor({ measures: [COUNT], order: [[ANSWER, "asc"]] }, { dataset })).toEqual([
      expect.objectContaining({ name: "query.order[0]", reason: "Can only be used in a filter." }),
    ]);
  });

  test(`holds a query to ${MAX_ANSWER_RULES} answer rules, nested ones included, naming the number`, () => {
    const rules = (count: number) =>
      Array.from({ length: count }, () => condition(ANSWER, "equals", ["q_delivery:opt_late"]));

    expect(MAX_ANSWER_RULES).toBe(5);
    expect(
      validateChartQuery({ measures: [COUNT], filters: [{ or: rules(MAX_ANSWER_RULES) }] }, { dataset }).ok
    ).toBe(true);
    expect(
      issuesFor({ measures: [COUNT], filters: [...rules(1), { and: rules(MAX_ANSWER_RULES) }] }, { dataset })
    ).toEqual([
      expect.objectContaining({
        name: "query.filters",
        code: "limit_exceeded",
        reason: `At most ${MAX_ANSWER_RULES} answer filters are allowed in one query, nested ones included.`,
      }),
    ]);
  });

  test(`answer rules count toward the ${MAX_FILTER_CONDITIONS}-condition budget too`, () => {
    const others = (count: number) =>
      Array.from({ length: count }, () => condition(SOURCE, "equals", ["web"]));
    const answers = Array.from({ length: MAX_ANSWER_RULES }, () =>
      condition(ANSWER, "equals", ["q_delivery:opt_late"])
    );

    expect(
      validateChartQuery(
        { measures: [COUNT], filters: [...answers, ...others(MAX_FILTER_CONDITIONS - MAX_ANSWER_RULES)] },
        { dataset }
      ).ok
    ).toBe(true);
    expect(
      validateChartQuery(
        {
          measures: [COUNT],
          filters: [{ and: [...answers, ...others(MAX_FILTER_CONDITIONS - MAX_ANSWER_RULES + 1)] }],
        },
        { dataset }
      ).ok
    ).toBe(false);
  });

  test("accepts a saved chart from before this change exactly as before", () => {
    const saved = {
      measures: [NPS, COUNT],
      dimensions: [SOURCE],
      filters: [
        condition(SOURCE, "equals", ["web"]),
        { or: [condition("FeedbackRecords.valueNumber", "gte", ["9"])] },
      ],
      timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange: "last 3 months" }],
    };

    expect(validateChartQuery(saved, { legacyDateRanges: true, dataset })).toEqual(
      validateChartQuery(saved, { legacyDateRanges: true })
    );
    expect(validateChartQuery(saved, { legacyDateRanges: true, dataset }).ok).toBe(true);
  });
});

describe("topic fields (ENG-6989)", () => {
  const TOPIC = "FeedbackRecords.topic";
  const SUBTOPIC = "FeedbackRecords.subtopic";
  const RESPONSE_TOPIC = "FeedbackRecords.responseTopic";
  const RESPONSE_SUBTOPIC = "FeedbackRecords.responseSubtopic";
  const active = {
    embeddedFields: [],
    topics: {
      status: "active" as const,
      labels: { topics: ["Billing", "Login"], subtopics: ["Billing › Invoices", "Login › Password reset"] },
    },
  };
  const issuesOf = (query: unknown, dataset?: TDatasetChartFields) => {
    const result = validateChartQuery(query, { dataset });
    return result.ok ? [] : result.issues;
  };

  test("accepts a topic chart on a dataset with current topics", () => {
    expect(
      issuesOf(
        {
          measures: [NPS],
          dimensions: [RESPONSE_TOPIC],
          filters: [
            condition(RESPONSE_SUBTOPIC, "equals", ["Billing › Invoices"]),
            condition(TOPIC, "notEquals", ["Login"]),
            condition(SUBTOPIC, "contains", ["Pass"]),
          ],
        },
        active
      )
    ).toEqual([]);
  });

  test("refuses a filter value that is not a current label, and names the current ones", () => {
    const [issue, ...rest] = issuesOf(
      { measures: [COUNT], filters: [condition(TOPIC, "equals", ["Billing", "Payments"])] },
      active
    );

    expect(rest).toEqual([]);
    expect(issue).toMatchObject({ name: "query.filters[0].values[1]", code: "invalid_reference" });
    expect(issue.reason).toContain("Current topics: Billing, Login.");
    expect(issue.reason).not.toContain("Payments");
  });

  test("checks a subtopic against the subtopics, written 'Topic › Subtopic'", () => {
    expect(
      issuesOf({ measures: [NPS], filters: [condition(RESPONSE_SUBTOPIC, "equals", ["Invoices"])] }, active)
    ).toEqual([
      expect.objectContaining({
        name: "query.filters[0].values[0]",
        reason: expect.stringContaining("Current subtopics: Billing › Invoices"),
      }),
    ]);
  });

  test("accepts a current subtopic of two labels as long as Hub allows, and no longer value", () => {
    const longest = `${"T".repeat(2048)} › ${"S".repeat(2048)}`;
    expect(longest).toHaveLength(MAX_TOPIC_FILTER_VALUE_LENGTH);
    const dataset = {
      embeddedFields: [],
      topics: { status: "active" as const, labels: { topics: ["T".repeat(2048)], subtopics: [longest] } },
    };

    expect(
      issuesOf({ measures: [NPS], filters: [condition(RESPONSE_SUBTOPIC, "equals", [longest])] }, dataset)
    ).toEqual([]);
    expect(
      issuesOf(
        { measures: [NPS], filters: [condition(RESPONSE_SUBTOPIC, "equals", [`${longest}x`])] },
        dataset
      )
    ).toEqual([
      expect.objectContaining({
        name: "query.filters[0].values[0]",
        reason: `Must be a string of at most ${MAX_TOPIC_FILTER_VALUE_LENGTH} characters.`,
      }),
    ]);
  });

  test("leaves a 'contains' fragment unchecked: it is part of a label, not one", () => {
    expect(
      issuesOf({ measures: [COUNT], filters: [condition(TOPIC, "contains", ["Bill"])] }, active)
    ).toEqual([]);
  });

  test("refuses 'is not' on topics in the response, which would keep a response that mentions it", () => {
    expect(
      issuesOf({ measures: [NPS], filters: [condition(RESPONSE_TOPIC, "notEquals", ["Billing"])] }, active)
    ).toEqual([
      expect.objectContaining({
        name: "query.filters[0].operator",
        reason: expect.stringContaining("equals, set, notSet"),
      }),
    ]);
  });

  test.each([
    ["inactive", "no active taxonomy"],
    ["forbidden", "the Topic labeling add-on"],
    ["unavailable", "could not be loaded"],
  ] as const)("refuses every topic field when the dataset's topics are %s", (status, reason) => {
    const issues = issuesOf(
      { measures: [COUNT], dimensions: [TOPIC], filters: [condition(RESPONSE_TOPIC, "set", undefined)] },
      { embeddedFields: [], topics: { status } }
    );

    expect(issues.map((issue) => issue.name)).toEqual(
      expect.arrayContaining(["query.dimensions[0]", "query.filters[0].member"])
    );
    expect(issues[0].reason).toContain(reason);
  });

  test("checks nothing about topics where they were not loaded: a saved chart keeps running", () => {
    const saved = {
      measures: [COUNT],
      dimensions: [TOPIC],
      filters: [condition(TOPIC, "equals", ["Renamed since"])],
    };

    expect(issuesOf(saved)).toEqual([]);
    expect(issuesOf(saved, { embeddedFields: [] })).toEqual([]);
  });

  test("refuses two response-topic conditions that would have to hold for one topic at once", () => {
    const issues = issuesOf({
      measures: [NPS],
      filters: [
        condition(RESPONSE_TOPIC, "equals", ["Billing"]),
        { and: [condition(RESPONSE_SUBTOPIC, "equals", ["Login › Password reset"])] },
      ],
    });

    expect(issues).toEqual([
      expect.objectContaining({
        name: "query.filters",
        reason: expect.stringContaining("one equals condition"),
      }),
    ]);
  });

  test("accepts response-topic conditions whose topics nest, and an `or` of them alone", () => {
    expect(
      issuesOf({
        measures: [NPS],
        filters: [
          condition(RESPONSE_TOPIC, "equals", ["Billing", "Login"]),
          condition(RESPONSE_TOPIC, "equals", ["Billing"]),
          { member: RESPONSE_TOPIC, operator: "set" },
        ],
      })
    ).toEqual([]);
    expect(
      issuesOf({
        measures: [NPS],
        filters: [
          {
            or: [
              condition(RESPONSE_TOPIC, "equals", ["Billing"]),
              condition(RESPONSE_TOPIC, "equals", ["Login"]),
            ],
          },
        ],
      })
    ).toEqual([]);
  });
});
