import { expect, test } from "vitest";
import { type TAppChartData, toBuilderChartData } from "./chart-resources";

test("the builder keeps everything a chart's data says about its rows", () => {
  const result: Required<TAppChartData> = {
    rows: [{ "FeedbackRecords.npsScore": 25 }],
    query: { measures: ["FeedbackRecords.npsScore"] },
    optionLabels: { a: "A" },
    fieldLabels: { b: "B" },
    memberLabels: { c: "C" },
    comparison: {
      compareWith: "previousPeriod",
      timeZone: "UTC",
      currentPeriod: { from: "2026-12-01", to: "2026-12-25" },
      earlierPeriod: { from: "2026-11-01", to: "2026-11-25" },
      earlierValue: 15,
    },
    table: { columns: [], sort: null, rowIds: [], nextCursor: null, timeZone: "UTC" },
    keyDrivers: {
      hasTopics: true,
      minimumAnswers: 30,
      score: 25,
      answers: 40,
      mentionedByAll: [],
      pickedTopics: [],
      ignoredFilters: [],
    },
  };
  const { rows, ...rest } = result;
  expect(toBuilderChartData(result)).toEqual({ ...rest, data: rows });
});
