import { describe, expect, test } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import { switchQueryShape } from "./query-shape";

const COLLECTED_AT = "FeedbackRecords.collectedAt";
const filters = [{ member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] }];
const byMonth: TChartQuery = {
  measures: ["FeedbackRecords.count"],
  dimensions: ["FeedbackRecords.topic"],
  filters,
  timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange: "This year" }],
};
const columns = [{ id: "when", type: "field", field: COLLECTED_AT }];

describe("switchQueryShape", () => {
  test("a table starts with the chart's filters and date range, and when each response came in", () => {
    expect(switchQueryShape({ query: byMonth, remembered: undefined, to: "responseTable" })).toEqual({
      query: {
        columns: [{ id: "column-1", type: "field", field: COLLECTED_AT }],
        filters,
        timeDimensions: [{ dimension: COLLECTED_AT, dateRange: "This year" }],
      },
      canRun: true,
    });
  });

  test("going back brings the measures, groups and time grouping back, narrowed as the table was", () => {
    const table = {
      columns,
      timeDimensions: [{ dimension: COLLECTED_AT, dateRange: "This month" }],
    } as TChartQuery;
    expect(switchQueryShape({ query: table, remembered: byMonth, to: "cube" })).toEqual({
      query: {
        measures: byMonth.measures,
        dimensions: byMonth.dimensions,
        timeDimensions: [{ dimension: COLLECTED_AT, granularity: "month", dateRange: "This month" }],
      },
      canRun: true,
    });
  });

  test("a table's own columns and order come back", () => {
    const remembered = { columns, sort: { columnId: "when", direction: "asc" } } as TChartQuery;
    expect(switchQueryShape({ query: { filters }, remembered, to: "responseTable" })).toEqual({
      query: { ...remembered, filters },
      canRun: true,
    });
  });

  test("a form that never ran leaves the other shape as it was", () => {
    expect(switchQueryShape({ query: undefined, remembered: byMonth, to: "cube" })).toEqual({
      query: byMonth,
      canRun: true,
    });
  });
});
