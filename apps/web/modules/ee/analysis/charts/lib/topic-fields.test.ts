import { describe, expect, test } from "vitest";
import {
  FIELD_VALUE_LOOKUP_LIMIT,
  FIELD_VALUE_SEARCH_MAX_LENGTH,
} from "@/modules/ee/analysis/lib/dimension-value-lookup";
import {
  MAX_TOPIC_VALUES_VERIFIED,
  findStaleTopicValues,
  getListedTopicFieldNames,
  getTopicPairingHints,
  getTopicValueGroups,
  splitTopicPath,
  toTopicFilterFields,
  topicValueSearch,
  topicValuesToVerify,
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

describe("topicValuesToVerify", () => {
  test("is empty while the list is unknown or whole: a missing value is then simply not current", () => {
    expect(topicValuesToVerify(["Old"], undefined)).toEqual([]);
    expect(topicValuesToVerify(["Old"], ["Billing"])).toEqual([]);
  });

  test("asks for the picked values a list cut at the lookup limit does not show", () => {
    const capped = Array.from({ length: FIELD_VALUE_LOOKUP_LIMIT }, (_, i) => `Topic ${i}`);
    expect(topicValuesToVerify(["Topic 3", "Beyond"], capped)).toEqual(["Beyond"]);
  });

  test("asks for at most MAX_TOPIC_VALUES_VERIFIED of them, each a request", () => {
    const capped = Array.from({ length: FIELD_VALUE_LOOKUP_LIMIT }, (_, i) => `Topic ${i}`);
    const beyond = Array.from({ length: 30 }, (_, i) => `Beyond ${i}`);
    expect(topicValuesToVerify(beyond, capped)).toEqual(beyond.slice(0, MAX_TOPIC_VALUES_VERIFIED));
  });
});

describe("topicValueSearch", () => {
  test("searches a label the lookup takes whole by itself", () => {
    expect(topicValueSearch("Billing › Refunds")).toBe("Billing › Refunds");
  });

  test("searches a longer label by its start, which the lookup takes, without splitting an emoji", () => {
    const long = `${"a".repeat(FIELD_VALUE_SEARCH_MAX_LENGTH - 1)}😀 › Refunds`;
    expect(topicValueSearch(long)).toBe("a".repeat(FIELD_VALUE_SEARCH_MAX_LENGTH - 1));
    expect(topicValueSearch(`${"b".repeat(300)} › Refunds`)).toBe("b".repeat(FIELD_VALUE_SEARCH_MAX_LENGTH));
  });
});

describe("findStaleTopicValues", () => {
  const capped = Array.from({ length: FIELD_VALUE_LOOKUP_LIMIT }, (_, i) => `Topic ${i}`);

  test("flags a picked value the current taxonomy no longer has", () => {
    expect(findStaleTopicValues(["Billing", "Old name"], ["Billing", "Pricing"], new Map())).toEqual([
      "Old name",
    ]);
  });

  test("flags nothing when every picked value is current", () => {
    expect(findStaleTopicValues(["Billing"], ["Billing"], new Map())).toEqual([]);
  });

  test("flags nothing while the list is unknown", () => {
    expect(findStaleTopicValues(["Billing"], undefined, new Map())).toEqual([]);
  });

  test("in a long taxonomy, flags a value the search for it does not find", () => {
    const verified = new Map([["Renamed", ["Renamed topic", "Topic 1"]]]);
    expect(findStaleTopicValues(["Renamed"], capped, verified)).toEqual(["Renamed"]);
  });

  test("in a long taxonomy, keeps a value the search finds", () => {
    const verified = new Map([["Beyond", ["Beyond", "Beyond two"]]]);
    expect(findStaleTopicValues(["Beyond"], capped, verified)).toEqual([]);
  });

  test("in a long taxonomy, flags nothing when the search for it was cut at the limit too", () => {
    // "Z" is a current label, but a hundred "AZ…" labels fill the search for it before it.
    const crowded = Array.from(
      { length: FIELD_VALUE_LOOKUP_LIMIT },
      (_, i) => `AZ${String(i).padStart(3, "0")}`
    );
    expect(findStaleTopicValues(["Z"], capped, new Map([["Z", crowded]]))).toEqual([]);
  });

  test("in a long taxonomy, flags nothing until the search has answered", () => {
    expect(findStaleTopicValues(["Beyond"], capped, new Map())).toEqual([]);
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

describe("getListedTopicFieldNames", () => {
  test("lists the dataset's topic fields", () => {
    expect(getListedTopicFieldNames([{ name: "FeedbackRecords.topic" }], [])).toEqual([
      "FeedbackRecords.topic",
    ]);
  });

  test("keeps a topic field the chart uses when the dataset's topics could not be loaded", () => {
    expect(
      getListedTopicFieldNames([], ["FeedbackRecords.sourceName", "FeedbackRecords.responseTopic"])
    ).toEqual(["FeedbackRecords.responseTopic"]);
  });

  test("lists a field once when the dataset has it and the chart uses it", () => {
    expect(getListedTopicFieldNames([{ name: "FeedbackRecords.topic" }], ["FeedbackRecords.topic"])).toEqual([
      "FeedbackRecords.topic",
    ]);
  });
});
