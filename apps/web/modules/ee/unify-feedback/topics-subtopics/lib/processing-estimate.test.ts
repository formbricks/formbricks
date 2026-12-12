import { describe, expect, test } from "vitest";
import { estimateTopicProcessingDuration, estimateTopicProcessingMinutes } from "./processing-estimate";

describe("estimateTopicProcessingMinutes", () => {
  test("never promises less than five minutes", () => {
    expect(estimateTopicProcessingMinutes(0)).toBe(5);
    expect(estimateTopicProcessingMinutes(420)).toBe(5);
  });

  test("grows by about five minutes per thousand records, rounded up", () => {
    expect(estimateTopicProcessingMinutes(1000)).toBe(5);
    expect(estimateTopicProcessingMinutes(2500)).toBe(13);
    expect(estimateTopicProcessingMinutes(24_000)).toBe(120);
  });
});

describe("estimateTopicProcessingDuration", () => {
  test("says minutes under an hour", () => {
    expect(estimateTopicProcessingDuration(11_000)).toEqual({ unit: "minutes", count: 55 });
  });

  test("says hours from an hour on, to the nearest half hour", () => {
    expect(estimateTopicProcessingDuration(12_000)).toEqual({ unit: "hours", count: 1 });
    expect(estimateTopicProcessingDuration(17_000)).toEqual({ unit: "hours", count: 1.5 });
    expect(estimateTopicProcessingDuration(24_000)).toEqual({ unit: "hours", count: 2 });
  });
});
