import { describe, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import type {
  TResponseTableColumn,
  TResponseTableQuery,
} from "@/modules/ee/analysis/lib/response-table/query";
import {
  applyColumnSelection,
  buildResponseTableQuery,
  getResponseTableFieldLabel,
  isResponseTableStateComplete,
  moveColumn,
  parseResponseTableState,
  toColumnOption,
  toFieldOption,
  toQuestionOption,
  toResponseTableQueryJson,
} from "./response-table-builder";

const when: TResponseTableColumn = { id: "column-1", type: "field", field: "FeedbackRecords.collectedAt" };
const nps: TResponseTableColumn = {
  id: "column-2",
  type: "answer",
  answerType: "nps",
  questionIds: ["nps"],
  label: "NPS",
};
const sentiment: TResponseTableColumn = { id: "mood", type: "field", field: "FeedbackRecords.sentiment" };
const questions = [
  { id: "nps", label: "NPS", answerType: "nps" as const, surveyNames: ["Relationship"] },
  { id: "improve", label: "x".repeat(300), answerType: "text" as const, surveyNames: ["Relationship"] },
];
const ids = (columns: readonly TResponseTableColumn[]) => columns.map(({ id }) => id);

describe("the form of a Response table", () => {
  const query: TResponseTableQuery = {
    columns: [when, nps],
    filters: [{ member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] }],
    timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", dateRange: "This month" }],
    sort: { columnId: "column-2", direction: "asc" },
  };

  test("reads a stored query and builds the same one", () => {
    expect(buildResponseTableQuery(parseResponseTableState(query))).toEqual(query);
  });

  test("drops the order when its column goes", () => {
    const state = parseResponseTableState(query);
    expect(buildResponseTableQuery({ ...state, columns: [when] })).not.toHaveProperty("sort");
  });

  test("never groups by time, whatever another chart type left behind", () => {
    const timeDimension = { dimension: "FeedbackRecords.collectedAt", granularity: "month" as const };
    const built = buildResponseTableQuery({ ...parseResponseTableState(query), timeDimension });
    expect(built.timeDimensions).toEqual([{ dimension: "FeedbackRecords.collectedAt" }]);
  });

  test("starts with when a response came in for a query of another chart type, and serialises both alike", () => {
    const cube: TChartQuery = { measures: ["FeedbackRecords.count"] };
    expect(parseResponseTableState(cube).columns).toEqual([when]);
    expect(toResponseTableQueryJson(cube)).toBe(toResponseTableQueryJson(undefined));
  });

  test("can run once it has columns, all named and with a question, and whole filters", () => {
    const state = parseResponseTableState(query);
    expect(isResponseTableStateComplete(state)).toBe(true);
    expect(isResponseTableStateComplete({ ...state, columns: [] })).toBe(false);
    expect(isResponseTableStateComplete({ ...state, columns: [{ ...nps, label: " " }] })).toBe(false);
    expect(isResponseTableStateComplete({ ...state, columns: [{ ...nps, questionIds: [] }] })).toBe(false);
    const half = { id: "f", field: "FeedbackRecords.sentiment", operator: "equals" as const, values: null };
    expect(isResponseTableStateComplete({ ...state, filters: [half] })).toBe(false);
  });
});

describe("the Columns picker", () => {
  test("keeps chosen columns, adds fields and questions in the order picked, and drops the rest", () => {
    const next = applyColumnSelection(
      [when, nps, sentiment],
      [
        toColumnOption("mood"),
        toColumnOption("column-1"),
        toFieldOption("FeedbackRecords.topic"),
        toQuestionOption("improve"),
      ],
      questions
    );
    expect(next.slice(0, 2)).toEqual([sentiment, when]);
    expect(next[2]).toEqual({ id: "column-4", type: "field", field: "FeedbackRecords.topic" });
    expect(next[3]).toMatchObject({
      id: "column-5",
      type: "answer",
      answerType: "text",
      questionIds: ["improve"],
    });
    // A question can be longer than a column's name may be.
    expect(next[3].label).toHaveLength(255);
  });

  test("never gives a new column an id that is taken", () => {
    const next = applyColumnSelection(
      [{ ...when, id: "column-2" }],
      [toColumnOption("column-2"), toFieldOption("x")],
      []
    );
    expect(ids(next)).toEqual(["column-2", "column-3"]);
  });

  test("moves a column one place and stops at the ends", () => {
    const columns = [when, nps, sentiment];
    expect(ids(moveColumn(columns, "mood", -1))).toEqual(["column-1", "mood", "column-2"]);
    expect(ids(moveColumn(columns, "column-1", 1))).toEqual(["column-2", "column-1", "mood"]);
    expect(ids(moveColumn(columns, "column-1", -1))).toEqual(ids(columns));
    expect(ids(moveColumn(columns, "mood", 1))).toEqual(ids(columns));
  });

  test("names an unnamed column by its field, an embedded key by its label", () => {
    const t = vi.fn((key: string) => key) as never;
    const region = { name: "FeedbackRecords.ed_region_d3a008ef", key: "region", label: "Region" } as never;
    expect(getResponseTableFieldLabel("FeedbackRecords.ed_region_d3a008ef", [region], t)).toBe("Region");
    expect(getResponseTableFieldLabel("FeedbackRecords.sentiment", [], t)).toContain("sentiment");
  });
});
