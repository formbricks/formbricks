import { describe, expect, test } from "vitest";
import {
  TOPIC_VALUES_LOOKUP_LIMIT,
  findStaleTopicValues,
  getTopicPairingHints,
  getTopicValueGroups,
  splitTopicPath,
  toTopicFilterFields,
} from "./topic-fields";

const TOPIC = "FeedbackRecords.topic";
const SUBTOPIC = "FeedbackRecords.subtopic";
const RESPONSE_TOPIC = "FeedbackRecords.responseTopic";
const RESPONSE_SUBTOPIC = "FeedbackRecords.responseSubtopic";
const NPS = "FeedbackRecords.npsScore";
const CSAT_AVG = "FeedbackRecords.csatAverage";
const COUNT = "FeedbackRecords.count";
const UNIQUE_RESPONSES = "FeedbackRecords.uniqueResponses";
const NEGATIVE_COUNT = "FeedbackRecords.negativeCount";

describe("getTopicPairingHints", () => {
  test("suggests the response-level field when a score is grouped by the record's own topic", () => {
    expect(getTopicPairingHints([NPS], [TOPIC])).toEqual([{ from: TOPIC, to: RESPONSE_TOPIC }]);
    expect(getTopicPairingHints([CSAT_AVG], [SUBTOPIC])).toEqual([{ from: SUBTOPIC, to: RESPONSE_SUBTOPIC }]);
  });

  test("suggests the record-level field when counts, sentiment or emotions use a response topic", () => {
    expect(getTopicPairingHints([COUNT], [RESPONSE_TOPIC])).toEqual([{ from: RESPONSE_TOPIC, to: TOPIC }]);
    expect(getTopicPairingHints([NEGATIVE_COUNT], [RESPONSE_SUBTOPIC])).toEqual([
      { from: RESPONSE_SUBTOPIC, to: SUBTOPIC },
    ]);
  });

  test("stays quiet for the pairings that work", () => {
    expect(getTopicPairingHints([NPS], [RESPONSE_TOPIC])).toEqual([]);
    expect(getTopicPairingHints([COUNT], [TOPIC])).toEqual([]);
    expect(getTopicPairingHints([UNIQUE_RESPONSES], [RESPONSE_TOPIC])).toEqual([]);
  });

  test("a score next to a count keeps the forward hint only", () => {
    expect(getTopicPairingHints([NPS, COUNT], [TOPIC])).toEqual([{ from: TOPIC, to: RESPONSE_TOPIC }]);
    expect(getTopicPairingHints([NPS, COUNT], [RESPONSE_TOPIC])).toEqual([]);
  });

  test("says nothing without measures or without a topic field", () => {
    expect(getTopicPairingHints([], [TOPIC])).toEqual([]);
    expect(getTopicPairingHints([NPS], ["FeedbackRecords.sourceType"])).toEqual([]);
  });

  test("lists each mismatched field once", () => {
    expect(getTopicPairingHints([NPS], [TOPIC, SUBTOPIC, TOPIC])).toEqual([
      { from: TOPIC, to: RESPONSE_TOPIC },
      { from: SUBTOPIC, to: RESPONSE_SUBTOPIC },
    ]);
  });
});

describe("splitTopicPath", () => {
  test("splits a subtopic value at the separator", () => {
    expect(splitTopicPath("Billing › Refunds")).toEqual({ topic: "Billing", subtopic: "Refunds" });
  });

  test("a topic has no subtopic", () => {
    expect(splitTopicPath("Billing")).toEqual({ topic: "Billing" });
  });

  test("keeps a separator inside the subtopic in the subtopic", () => {
    expect(splitTopicPath("A › B › C")).toEqual({ topic: "A", subtopic: "B › C" });
  });
});

describe("getTopicValueGroups", () => {
  test("lists topics flat, sorted", () => {
    expect(getTopicValueGroups(TOPIC, ["Pricing", "Billing"])).toEqual([
      {
        heading: undefined,
        options: [
          { value: "Billing", label: "Billing" },
          { value: "Pricing", label: "Pricing" },
        ],
      },
    ]);
  });

  test("nests subtopics under their topic, labelled by the subtopic", () => {
    expect(
      getTopicValueGroups(RESPONSE_SUBTOPIC, ["Billing › Refunds", "Pricing › Plans", "Billing › Invoices"])
    ).toEqual([
      {
        heading: "Billing",
        options: [
          { value: "Billing › Invoices", label: "Invoices" },
          { value: "Billing › Refunds", label: "Refunds" },
        ],
      },
      { heading: "Pricing", options: [{ value: "Pricing › Plans", label: "Plans" }] },
    ]);
  });
});

describe("findStaleTopicValues", () => {
  test("flags a picked value the current taxonomy no longer has", () => {
    expect(findStaleTopicValues(["Billing", "Old name"], ["Billing", "Pricing"])).toEqual(["Old name"]);
  });

  test("flags nothing when every picked value is current", () => {
    expect(findStaleTopicValues(["Billing"], ["Billing"])).toEqual([]);
  });

  test("flags nothing while the list is unknown", () => {
    expect(findStaleTopicValues(["Billing"], undefined)).toEqual([]);
  });

  test("flags nothing when the list was cut at the lookup limit, since the value may be beyond it", () => {
    const capped = Array.from({ length: TOPIC_VALUES_LOOKUP_LIMIT }, (_, i) => `Topic ${i}`);
    expect(findStaleTopicValues(["Missing"], capped)).toEqual([]);
  });
});

describe("toTopicFilterFields", () => {
  test("picks the topic fields out of a dataset's catalog, with their operators", () => {
    const catalogFields = [
      { name: "FeedbackRecords.sourceName", filterOperators: ["equals"] },
      { name: RESPONSE_TOPIC, filterOperators: ["equals", "set", "notSet"] },
      { name: "FeedbackRecords.ed_plan", filterOperators: ["equals"] },
      { name: TOPIC, filterOperators: ["equals", "notEquals"] },
    ];
    expect(toTopicFilterFields(catalogFields)).toEqual([
      { name: RESPONSE_TOPIC, filterOperators: ["equals", "set", "notSet"] },
      { name: TOPIC, filterOperators: ["equals", "notEquals"] },
    ]);
  });

  test("is empty for a catalog without topics, and for none", () => {
    expect(toTopicFilterFields([{ name: "FeedbackRecords.sourceName", filterOperators: [] }])).toEqual([]);
    expect(toTopicFilterFields(undefined)).toEqual([]);
  });
});
