import { describe, expect, test } from "vitest";
import type { TDatasetChartFields } from "@/modules/ee/analysis/lib/field-catalog";
import {
  MAX_RESPONSE_TABLE_COLUMNS,
  MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH,
  MAX_RESPONSE_TABLE_QUESTIONS,
  type TResponseTableQuery,
  type TResponseTableQuestion,
} from "./query";
import { checkResponseTableSort, validateResponseTableQuery } from "./validator";

const REGION = "FeedbackRecords.ed_region_d3a008ef";
const question = (id: string, answerType: TResponseTableQuestion["answerType"]): TResponseTableQuestion => ({
  id,
  label: id,
  answerType,
  surveyNames: ["Relationship"],
});
const dataset: TDatasetChartFields = {
  embeddedFields: [{ name: REGION, key: "Region" }],
  responseTableQuestions: [
    question("nps", "nps"),
    question("nps_support", "nps"),
    question("csat", "csat"),
    question("comment", "text"),
    question("features", "multi"),
  ],
};

const when = { id: "when", type: "field", field: "FeedbackRecords.collectedAt" } as const;
const score = { id: "score", type: "answer", answerType: "nps", questionIds: ["nps"], label: "NPS" } as const;
const comment = {
  id: "comment",
  type: "answer",
  answerType: "text",
  questionIds: ["comment"],
  label: "Comment",
} as const;
const region = { id: "region", type: "field", field: REGION, label: "Region" } as const;

const validate = (input: unknown, withDataset: TDatasetChartFields | undefined = dataset) =>
  validateResponseTableQuery(input, { dataset: withDataset });
const issuesOf = (input: unknown, withDataset?: TDatasetChartFields) => {
  const result = validate(input, withDataset);
  return result.ok ? [] : result.issues;
};

describe("validateResponseTableQuery", () => {
  test("keeps columns, filters, date range and sort of a valid table", () => {
    const query: TResponseTableQuery = {
      columns: [
        { ...when },
        { ...score, questionIds: ["nps", "nps_support"] },
        { ...comment, questionIds: ["comment"] },
        { ...region },
        { id: "sentiment", type: "field", field: "FeedbackRecords.sentiment" },
        { id: "emotions", type: "field", field: "FeedbackRecords.emotions" },
        { id: "topic", type: "field", field: "FeedbackRecords.topic" },
      ],
      filters: [{ member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] }],
      timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "last 30 days" }],
      sort: { columnId: "score", direction: "asc" },
    };
    expect(validate(query)).toEqual({ ok: true, query });
  });

  test("takes 15 columns and refuses a sixteenth", () => {
    const columns = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...when, id: `c${index}` }));
    expect(validate({ columns: columns(MAX_RESPONSE_TABLE_COLUMNS) }).ok).toBe(true);
    expect(issuesOf({ columns: columns(MAX_RESPONSE_TABLE_COLUMNS + 1) })).toEqual([
      { name: "query.columns", reason: "At most 15 columns are allowed.", code: "limit_exceeded" },
    ]);
  });

  test.each([undefined, [], "when", {}])("needs at least one column: %j", (columns) => {
    expect(issuesOf({ columns })).toEqual([
      { name: "query.columns", reason: "A Response table needs at least one column." },
    ]);
  });

  test("refuses questions of different answer types in one column", () => {
    expect(issuesOf({ columns: [{ ...score, questionIds: ["nps", "csat"] }] })).toEqual([
      {
        name: "query.columns[0].questionIds[1]",
        reason:
          "A column's questions all have the column's answer type: this one is 'csat', the column is 'nps'.",
        code: "invalid_reference",
      },
    ]);
  });

  test("refuses a question the dataset does not have, but only where its questions are known", () => {
    const query = { columns: [{ ...score, questionIds: ["gone"] }] };
    expect(issuesOf(query)).toMatchObject([
      { name: "query.columns[0].questionIds[0]", code: "invalid_reference" },
    ]);
    // Reading a saved table loads no questions: one removed from its survey keeps its answers.
    expect(validate(query, { embeddedFields: [] }).ok).toBe(true);
  });

  test("takes 25 questions in a column and refuses another, a repeated or an empty list", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `q${index}`);
    const withIds = (questionIds: unknown) =>
      validate({ columns: [{ ...score, questionIds }] }, { embeddedFields: [] }).ok;
    expect(withIds(ids(MAX_RESPONSE_TABLE_QUESTIONS))).toBe(true);
    expect(withIds(ids(MAX_RESPONSE_TABLE_QUESTIONS + 1))).toBe(false);
    expect(withIds(["nps", "nps"])).toBe(false);
    expect(withIds([])).toBe(false);
    expect(withIds("nps")).toBe(false);
  });

  test.each<[string | number, string]>([
    ["FeedbackRecords.npsScore", "a measure"],
    ["FeedbackRecords.valueText", "another dimension"],
    ["FeedbackRecords.tenantId", "a hidden member"],
    ["FeedbackRecords.ed_other_00000000", "another dataset's key"],
    [7, "not a name"],
  ])("refuses the field %s (%s)", (field) => {
    expect(issuesOf({ columns: [{ ...when, field }] })).toMatchObject([
      { name: "query.columns[0].field", code: "invalid_reference" },
    ]);
  });

  test("refuses a Topic column on a dataset without topics", () => {
    const query = { columns: [{ id: "topic", type: "field", field: "FeedbackRecords.topic" }] };
    expect(issuesOf(query, { ...dataset, topics: { status: "inactive" } })).toMatchObject([
      { name: "query.columns[0].field", code: "invalid_reference" },
    ]);
    expect(validate(query).ok).toBe(true);
  });

  test("refuses a NULL byte, which Postgres cannot store", () => {
    expect(issuesOf({ columns: [{ ...score, label: "N\u0000PS" }] })).toMatchObject([
      { name: "query.columns[0].label" },
    ]);
    expect(issuesOf({ columns: [{ ...score, questionIds: ["n\u0000ps"] }] })).toMatchObject([
      { name: "query.columns[0].questionIds" },
    ]);
  });

  test("names every answer column, trims labels and bounds them", () => {
    expect(issuesOf({ columns: [{ ...score, label: "  " }] })).toMatchObject([
      { name: "query.columns[0].label" },
    ]);
    const { label: _label, ...unnamed } = score;
    expect(issuesOf({ columns: [unnamed] })).toMatchObject([{ name: "query.columns[0].label" }]);
    expect(validate({ columns: [{ ...when, label: " Day " }] })).toEqual({
      ok: true,
      query: { columns: [{ ...when, label: "Day" }] },
    });
    const long = "x".repeat(MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH);
    expect(validate({ columns: [{ ...when, label: long }] }).ok).toBe(true);
    expect(validate({ columns: [{ ...when, label: `${long}x` }] }).ok).toBe(false);
  });

  test("refuses repeated and malformed column ids", () => {
    expect(issuesOf({ columns: [when, { ...region, id: "when" }] })).toMatchObject([
      { name: "query.columns[1].id" },
    ]);
    expect(issuesOf({ columns: [{ ...when, id: "a b" }] })).toMatchObject([{ name: "query.columns[0].id" }]);
    expect(issuesOf({ columns: [{ ...when, id: "__proto__" }] })).toMatchObject([
      { name: "query.columns[0].id" },
    ]);
  });

  test("refuses keys a table does not take, by name", () => {
    expect(
      issuesOf({
        columns: [{ ...when, questionIds: ["nps"] }],
        measures: ["FeedbackRecords.count"],
        limit: 5,
      })
    ).toMatchObject([
      { name: "query.measures", code: "unsupported_field" },
      { name: "query.limit", code: "unsupported_field" },
      { name: "query.columns[0].questionIds", code: "unsupported_field" },
    ]);
  });

  test("checks filters and the date range as the chart query validator does", () => {
    expect(
      issuesOf({
        columns: [when],
        filters: [{ member: "FeedbackRecords.tenantId", operator: "equals", values: ["x"] }],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "last blue moon" }],
      })
    ).toMatchObject([{ name: "query.timeDimensions[0].dateRange" }, { name: "query.filters[0].member" }]);
  });

  test("refuses a time grouping: a table has one row per response", () => {
    expect(
      issuesOf({
        columns: [when],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "day" }],
      })
    ).toMatchObject([{ name: "query.timeDimensions[0].granularity" }]);
  });

  test("refuses anything that is not an object", () => {
    expect(issuesOf("columns")).toEqual([
      { name: "query", reason: "Must be a Response table query object." },
    ]);
  });
});

describe("the sort", () => {
  const columns = validate({
    columns: [
      when,
      score,
      region,
      comment,
      { id: "features", type: "answer", answerType: "multi", questionIds: ["features"], label: "Features" },
      { id: "sentiment", type: "field", field: "FeedbackRecords.sentiment" },
      { id: "emotions", type: "field", field: "FeedbackRecords.emotions" },
      { id: "topic", type: "field", field: "FeedbackRecords.topic" },
    ],
  });
  if (!columns.ok) throw new Error("fixture");

  test.each(["when", "score", "region"])("can be the column %s", (columnId) => {
    const sort = { columnId, direction: "desc" };
    expect(checkResponseTableSort(sort, columns.query.columns, "sort")).toEqual({ ok: true, sort });
  });

  test.each(["comment", "features", "sentiment", "emotions", "topic"])(
    "cannot be the column %s, and says what can",
    (columnId) => {
      expect(checkResponseTableSort({ columnId, direction: "asc" }, columns.query.columns, "sort")).toEqual({
        ok: false,
        issues: [
          {
            name: "sort.columnId",
            reason:
              "A table can only be sorted by Collected at, a number answer or embedded data, and this column is none of them.",
            code: "invalid_reference",
          },
        ],
      });
    }
  );

  test("names a column of the table and a direction", () => {
    const check = (sort: unknown) => checkResponseTableSort(sort, columns.query.columns, "sort");
    expect(check({ columnId: "gone", direction: "asc" })).toMatchObject({
      ok: false,
      issues: [{ name: "sort.columnId", reason: "Not a column of this table." }],
    });
    expect(check({ columnId: "score", direction: "up" })).toMatchObject({
      ok: false,
      issues: [{ name: "sort.direction" }],
    });
    expect(check("score")).toMatchObject({ ok: false, issues: [{ name: "sort" }] });
    expect(issuesOf({ columns: [when], sort: { columnId: "gone", direction: "asc" } })).toMatchObject([
      { name: "query.sort.columnId" },
    ]);
  });
});
