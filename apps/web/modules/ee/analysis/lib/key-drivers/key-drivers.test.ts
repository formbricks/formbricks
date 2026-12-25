import { describe, expect, test } from "vitest";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { computeKeyDrivers } from "./impact";
import { findPickedTopics, splitTopicFilters } from "./topic-picks";
import { findKeyDriversIssues, validateKeyDriversQuery } from "./validator";

const TOPIC = "FeedbackRecords.responseTopic";
const SUBTOPIC = "FeedbackRecords.responseSubtopic";
const NPS = "FeedbackRecords.npsScore";
const CSAT = "FeedbackRecords.csatScore";

const npsRow = (topic: string | null, answers: number, promoters: number, detractors: number) => ({
  [TOPIC]: topic,
  "FeedbackRecords.npsCount": String(answers),
  "FeedbackRecords.promoterCount": String(promoters),
  "FeedbackRecords.detractorCount": String(detractors),
});

/**
 * Ten answers, worked out by hand: 5 promoters, 3 detractors, NPS 20.
 * Billing: 4 answers, 1 promoter, 3 detractors. Without it 6 answers, 4 − 0, NPS 66.7. Impact 20 − 66.7 = −46.7.
 * Support: 3 answers, 3 promoters. Without it 7 answers, 2 − 3, NPS −14.3. Impact 20 + 14.3 = +34.3.
 */
const TOTALS = npsRow(null, 10, 5, 3);
const BY_TOPIC = [
  npsRow("Support", 3, 3, 0),
  npsRow("Billing", 4, 1, 3),
  npsRow("Loyalty", 2, 1, 0),
  npsRow(null, 1, 0, 0),
];

describe("computeKeyDrivers", () => {
  const compute = (minimumAnswers: number, byTopic = BY_TOPIC) =>
    computeKeyDrivers({ query: { score: NPS, dimension: TOPIC }, totals: TOTALS, byTopic, minimumAnswers });

  test("is the score of all responses less the score of those without the Topic, worst first", () => {
    const { rows, score, answers } = compute(3);
    expect(score).toBeCloseTo(20);
    expect(answers).toBe(10);
    expect(rows.map((row) => row[TOPIC])).toEqual(["Billing", "Support"]);
    expect(rows[0].impact).toBeCloseTo(-46.667, 2);
    expect(rows[0][NPS]).toBeCloseTo(-50);
    expect(rows[0]["FeedbackRecords.npsCount"]).toBe(4);
    expect(rows[1].impact).toBeCloseTo(34.286, 2);
  });

  test("shows a Topic with exactly the minimum and leaves out one with fewer", () => {
    expect(compute(4).rows.map((row) => row[TOPIC])).toEqual(["Billing"]);
    expect(compute(5).rows).toEqual([]);
  });

  test("has no bar for responses without a Topic", () => {
    expect(compute(1).rows.map((row) => row[TOPIC])).toEqual(["Billing", "Loyalty", "Support"]);
  });

  test("leaves out a Topic every response mentions, as nothing is left to compare it with", () => {
    const { rows, mentionedByAll } = compute(1, [npsRow("Billing", 10, 5, 3), npsRow("Support", 3, 3, 0)]);
    expect(rows.map((row) => row[TOPIC])).toEqual(["Support"]);
    expect(mentionedByAll).toEqual(["Billing"]);
  });

  test("explains CSAT by the share of satisfied answers", () => {
    // 10 answers, 6 satisfied: 60. Delivery: 5 answers, 2 satisfied. Without it 4 of 5: 80. Impact −20.
    const csat = (topic: string | null, answers: number, satisfied: number) => ({
      [TOPIC]: topic,
      "FeedbackRecords.csatCount": answers,
      "FeedbackRecords.csatSatisfiedCount": satisfied,
    });
    const { rows } = computeKeyDrivers({
      query: { score: CSAT, dimension: TOPIC },
      totals: csat(null, 10, 6),
      byTopic: [csat("Delivery", 5, 2)],
      minimumAnswers: 5,
    });
    expect(rows[0].impact).toBeCloseTo(-20);
  });

  test("answers with no score and no rows when nobody answered", () => {
    expect(
      computeKeyDrivers({
        query: { score: NPS, dimension: TOPIC },
        totals: undefined,
        byTopic: [],
        minimumAnswers: 30,
      })
    ).toEqual({ rows: [], score: null, answers: 0, mentionedByAll: [] });
  });
});

describe("a Key drivers query", () => {
  test("is one score by Response topic or Response subtopic", () => {
    expect(findKeyDriversIssues({ measures: [NPS], dimensions: [TOPIC] })).toEqual([]);
    expect(findKeyDriversIssues({ measures: [CSAT], dimensions: [SUBTOPIC] })).toEqual([]);
  });

  test.each([
    ["query.measures", { measures: ["FeedbackRecords.count"], dimensions: [TOPIC] }],
    ["query.measures", { measures: [NPS, CSAT], dimensions: [TOPIC] }],
    ["query.dimensions", { measures: [NPS] }],
    ["query.dimensions", { measures: [NPS], dimensions: ["FeedbackRecords.topic"] }],
    ["query.limit", { measures: [NPS], dimensions: [TOPIC], limit: 5 }],
    [
      "query.timeDimensions[0].granularity",
      {
        measures: [NPS],
        dimensions: [TOPIC],
        timeDimensions: [{ dimension: "FeedbackRecords.collectedAt", granularity: "month" as const }],
      },
    ],
  ])("names %s when it does not fit", (name, query) => {
    expect(findKeyDriversIssues(query).map((issue) => issue.name)).toEqual([name]);
  });

  test("still has to be a valid chart query", () => {
    const validated = validateKeyDriversQuery({ measures: ["FeedbackRecords.nope"], dimensions: [TOPIC] });
    expect(validated.ok).toBe(false);
  });
});

describe("a person's Topic filters", () => {
  const filter = (
    id: string,
    field: string,
    operator: TDashboardFilter["operator"] = "equals"
  ): TDashboardFilter => ({ id, field, operator, label: field });

  test("are the four topic fields, and no other filter", () => {
    const topicFields = ["topic", "subtopic", "responseTopic", "responseSubtopic"].map((name) =>
      filter(name, `FeedbackRecords.${name}`)
    );
    const channel = filter("channel", "FeedbackRecords.sourceName");
    const picks = Object.fromEntries(topicFields.map(({ id }) => [id, ["Billing"]]));
    expect(splitTopicFilters([...topicFields, channel], picks)).toEqual({
      applied: [channel],
      ignored: topicFields,
    });
  });

  test("highlight the picked Topic, its Subtopics, or the Topic of a picked Subtopic", () => {
    const picked = (dimension: string, rows: string[], field: string, value: string) =>
      findPickedTopics(rows, dimension, [filter("a", field)], { a: [value] });
    const subtopics = ["Billing › Refunds", "Billing › Invoices", "Billing plus › Refunds"];

    expect(picked(TOPIC, ["Billing", "Support"], "FeedbackRecords.topic", "Billing")).toEqual(["Billing"]);
    expect(picked(SUBTOPIC, subtopics, TOPIC, "Billing")).toEqual(subtopics.slice(0, 2));
    expect(picked(SUBTOPIC, subtopics, SUBTOPIC, "Billing › Refunds")).toEqual(["Billing › Refunds"]);
    expect(picked(TOPIC, ["Billing", "Support"], SUBTOPIC, "Billing › Refunds")).toEqual(["Billing"]);
  });

  test("highlight nothing for a filter that names no Topic", () => {
    expect(findPickedTopics(["Billing"], TOPIC, [filter("a", TOPIC, "set")], { a: [] })).toEqual([]);
    expect(
      findPickedTopics(["Billing"], TOPIC, [filter("a", "FeedbackRecords.topic", "notEquals")], {
        a: ["Billing"],
      })
    ).toEqual([]);
  });
});
