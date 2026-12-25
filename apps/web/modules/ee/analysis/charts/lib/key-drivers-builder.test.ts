import { describe, expect, test } from "vitest";
import { buildKeyDriversQuery, isKeyDriversStateComplete, parseKeyDriversState } from "./key-drivers-builder";
import { switchQueryShape } from "./query-shape";

const NPS = "FeedbackRecords.npsScore";
const CSAT = "FeedbackRecords.csatScore";
const RESPONSE_TOPIC = "FeedbackRecords.responseTopic";
const REGION = { member: "FeedbackRecords.sourceName", operator: "equals" as const, values: ["Web"] };
const THIS_YEAR = { dimension: "FeedbackRecords.collectedAt", dateRange: "this year" };

describe("the Key drivers form", () => {
  test("starts on NPS by Topic", () => {
    expect(buildKeyDriversQuery(parseKeyDriversState(undefined))).toEqual({
      measures: [NPS],
      dimensions: [RESPONSE_TOPIC],
    });
  });

  test("keeps a saved query as it is", () => {
    const query = {
      measures: [CSAT],
      dimensions: ["FeedbackRecords.responseSubtopic"],
      filters: [REGION],
      timeDimensions: [THIS_YEAR],
    };
    expect(buildKeyDriversQuery(parseKeyDriversState(query))).toEqual(query);
  });

  test("waits for a half-filled filter", () => {
    const state = parseKeyDriversState(undefined);
    expect(isKeyDriversStateComplete(state)).toBe(true);
    const half = parseKeyDriversState({ filters: [{ ...REGION, values: [] }] });
    expect(isKeyDriversStateComplete(half)).toBe(false);
  });
});

describe("switching to and from Key drivers", () => {
  test("takes the score, the topic field, the filters and the range along, not the time buckets", () => {
    const { query, canRun } = switchQueryShape({
      query: {
        measures: ["FeedbackRecords.count", CSAT],
        dimensions: ["FeedbackRecords.subtopic"],
        filters: [REGION],
        timeDimensions: [{ ...THIS_YEAR, granularity: "month" }],
      },
      remembered: undefined,
      to: "keyDrivers",
    });
    expect(canRun).toBe(true);
    expect(query).toEqual({
      measures: [CSAT],
      dimensions: ["FeedbackRecords.responseSubtopic"],
      filters: [REGION],
      timeDimensions: [THIS_YEAR],
    });
  });

  test("runs right away from a blank chart", () => {
    expect(switchQueryShape({ query: undefined, remembered: undefined, to: "keyDrivers" })).toEqual({
      query: { measures: [NPS], dimensions: [RESPONSE_TOPIC] },
      canRun: true,
    });
  });

  test("goes back to the chart it came from, with the filters as they are now", () => {
    const { query } = switchQueryShape({
      query: { measures: [NPS], dimensions: [RESPONSE_TOPIC], filters: [REGION] },
      remembered: { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.sentiment"] },
      to: "cube",
    });
    expect(query).toEqual({
      measures: ["FeedbackRecords.count"],
      dimensions: ["FeedbackRecords.sentiment"],
      filters: [REGION],
    });
  });

  test("shows a saved Key drivers query as any other chart when there is nothing to go back to", () => {
    const query = { measures: [NPS], dimensions: [RESPONSE_TOPIC], filters: [REGION] };
    expect(switchQueryShape({ query, remembered: undefined, to: "cube" })).toEqual({ query, canRun: true });
  });
});
