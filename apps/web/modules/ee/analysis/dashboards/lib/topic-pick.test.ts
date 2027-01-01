import { describe, expect, test } from "vitest";
import {
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  SUBTOPIC_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
} from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TDashboardFilterState } from "./dashboard-filter-state";
import { NO_VALUE_PICK } from "./dashboard-filters";
import type { TPickedOpenFilter } from "./open-filter-picks";
import { isTopicPicked, pickTopic } from "./topic-pick";

const REGION: TDashboardFilterState = {
  field: "FeedbackRecords.sourceName",
  operator: "equals",
  values: ["Web"],
};
const own = (field: string, ...values: string[]): TDashboardFilterState => ({
  field,
  operator: "equals",
  values,
});
const pinned = (
  id: string,
  field: string,
  values: string[],
  operator: "equals" | "notEquals" = "equals"
): TPickedOpenFilter => ({
  filter: { id, field, operator, label: id, values: [] },
  values,
  isChanged: values.length > 0,
});

const PRICING = { dimension: TOPIC_DIMENSION_ID, value: "Pricing" };
const FEES = { dimension: SUBTOPIC_DIMENSION_ID, value: "Pricing › Fees" };

describe("pickTopic with the person's own filters", () => {
  test("adds the response's Topic, whichever Topic field the chart is grouped by", () => {
    const added = {
      personal: [REGION, own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing")],
      openPicks: {},
      effect: "added",
      field: RESPONSE_TOPIC_DIMENSION_ID,
    };
    expect(pickTopic({ personal: [REGION], open: [] }, PRICING)).toEqual(added);
    expect(
      pickTopic({ personal: [REGION], open: [] }, { ...PRICING, dimension: RESPONSE_TOPIC_DIMENSION_ID })
    ).toEqual(added);
  });

  test("replaces another Topic, and a Subtopic replaces a Topic", () => {
    const personal = [own(RESPONSE_TOPIC_DIMENSION_ID, "Booking"), REGION];
    expect(pickTopic({ personal, open: [] }, PRICING).personal).toEqual([
      REGION,
      own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing"),
    ]);
    expect(pickTopic({ personal, open: [] }, FEES).personal).toEqual([
      REGION,
      own(RESPONSE_SUBTOPIC_DIMENSION_ID, "Pricing › Fees"),
    ]);
  });

  test("clears the Topic that is picked, but narrows several picked to the one clicked", () => {
    const one = { personal: [REGION, own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing")], open: [] };
    expect(isTopicPicked(one, PRICING)).toBe(true);
    expect(pickTopic(one, PRICING)).toEqual({
      personal: [REGION],
      openPicks: {},
      effect: "removed",
      field: RESPONSE_TOPIC_DIMENSION_ID,
    });

    const two = { personal: [own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing", "Booking")], open: [] };
    expect(isTopicPicked(two, PRICING)).toBe(false);
    expect(pickTopic(two, PRICING).personal).toEqual([own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing")]);
  });

  test("clears the same Topic whichever way it was filtered", () => {
    const byRecord = { personal: [own(TOPIC_DIMENSION_ID, "Pricing")], open: [] };
    expect(pickTopic(byRecord, PRICING).personal).toEqual([]);

    const pinnedSince = {
      personal: [own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing")],
      open: [pinned("t", TOPIC_DIMENSION_ID, [])],
    };
    expect(pickTopic(pinnedSince, PRICING)).toMatchObject({ personal: [], openPicks: {}, effect: "removed" });

    const noValue = { personal: [own(RESPONSE_TOPIC_DIMENSION_ID, NO_VALUE_PICK)], open: [] };
    expect(pickTopic(noValue, { ...PRICING, value: null }).personal).toEqual([]);
  });

  test("picks a Topic of the same name as a Subtopic filter as another one", () => {
    const view = { personal: [own(RESPONSE_SUBTOPIC_DIMENSION_ID, "Pricing")], open: [] };
    expect(isTopicPicked(view, PRICING)).toBe(false);
  });

  test("keeps a filter that leaves a Topic out", () => {
    const without: TDashboardFilterState = {
      field: TOPIC_DIMENSION_ID,
      operator: "notEquals",
      values: ["Booking"],
    };
    expect(pickTopic({ personal: [without], open: [] }, PRICING).personal).toEqual([
      without,
      own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing"),
    ]);
  });

  test("takes Unclassified as responses without a Topic, and clears it again", () => {
    const pick = { dimension: TOPIC_DIMENSION_ID, value: null };
    const { personal } = pickTopic({ personal: [], open: [] }, pick);
    expect(personal).toEqual([{ field: RESPONSE_TOPIC_DIMENSION_ID, operator: "notSet", values: [] }]);
    expect(pickTopic({ personal, open: [] }, pick).personal).toEqual([]);
  });
});

describe("pickTopic with a pinned Topic filter", () => {
  test("changes the pinned filter's pick, and clears it to All", () => {
    const view = { personal: [REGION], open: [pinned("t", TOPIC_DIMENSION_ID, ["Booking"])] };
    expect(pickTopic(view, PRICING)).toEqual({
      personal: [REGION],
      openPicks: { t: ["Pricing"] },
      effect: "replaced",
      field: TOPIC_DIMENSION_ID,
    });

    const picked = { personal: [], open: [pinned("t", TOPIC_DIMENSION_ID, ["Pricing"])] };
    expect(isTopicPicked(picked, PRICING)).toBe(true);
    expect(pickTopic(picked, PRICING)).toMatchObject({
      personal: [],
      openPicks: { t: [] },
      effect: "removed",
    });
  });

  test("picks in the response's Topic filter where both are pinned, and empties the other", () => {
    const open = [
      pinned("record", TOPIC_DIMENSION_ID, ["Booking"]),
      pinned("response", RESPONSE_TOPIC_DIMENSION_ID, []),
    ];
    expect(pickTopic({ personal: [], open }, PRICING).openPicks).toEqual({
      record: [],
      response: ["Pricing"],
    });
  });

  test("a Subtopic, or Unclassified, empties a pinned Topic filter and becomes the person's own", () => {
    const open = [pinned("t", RESPONSE_TOPIC_DIMENSION_ID, ["Booking"])];
    expect(pickTopic({ personal: [], open }, FEES)).toEqual({
      personal: [own(RESPONSE_SUBTOPIC_DIMENSION_ID, "Pricing › Fees")],
      openPicks: { t: [] },
      effect: "replaced",
      field: RESPONSE_SUBTOPIC_DIMENSION_ID,
    });
    expect(pickTopic({ personal: [], open }, { ...PRICING, value: null })).toMatchObject({
      personal: [{ field: RESPONSE_TOPIC_DIMENSION_ID, operator: "notSet", values: [] }],
      openPicks: { t: [] },
    });
  });

  test("never picks in a pinned filter that leaves Topics out", () => {
    const open = [pinned("t", TOPIC_DIMENSION_ID, ["Booking"], "notEquals")];
    expect(pickTopic({ personal: [], open }, PRICING)).toEqual({
      personal: [own(RESPONSE_TOPIC_DIMENSION_ID, "Pricing")],
      openPicks: {},
      effect: "added",
      field: RESPONSE_TOPIC_DIMENSION_ID,
    });
  });
});
