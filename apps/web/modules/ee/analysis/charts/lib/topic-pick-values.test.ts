import { describe, expect, test } from "vitest";
import { EMPTY_GROUP_VALUE } from "./chart-series";
import { getSeriesValues, toTopicPick } from "./topic-pick-values";

describe("toTopicPick", () => {
  test.each([
    ["Pricing", "Pricing"],
    [EMPTY_GROUP_VALUE, null],
    [null, null],
    [undefined, null],
  ])("reads the chart value %j as %j", (value, expected) => {
    expect(toTopicPick("FeedbackRecords.topic", value)).toEqual({
      dimension: "FeedbackRecords.topic",
      value: expected,
    });
  });
});

describe("getSeriesValues", () => {
  test("takes each series' value on the asked grouping", () => {
    const groups = { a: ["Web", "Pricing"], b: ["App", "Booking"] };
    expect(getSeriesValues(groups, 1)).toEqual({ a: "Pricing", b: "Booking" });
  });
});
