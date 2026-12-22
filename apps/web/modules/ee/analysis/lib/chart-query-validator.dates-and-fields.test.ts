import { describe, expect, test } from "vitest";
import { MAX_ANSWER_RULES } from "./answer-filter";
import {
  MAX_FILTER_CONDITIONS,
  MAX_TOPIC_FILTER_VALUE_LENGTH,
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
