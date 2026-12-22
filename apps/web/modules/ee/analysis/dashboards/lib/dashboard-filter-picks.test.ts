import { describe, expect, test } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import {
  findPickIssues,
  narrowWithFilters,
  pickValuesOf,
  resolvePicksForDataset,
  toPickRule,
  withLockedFilters,
} from "./dashboard-filter-picks";
import { NO_VALUE_PICK, type TDashboardFilter } from "./dashboard-filters";

const SOURCE = "FeedbackRecords.sourceName";
const UTC_CLOCK = { timeZone: "UTC" };
const A = "clfi000000000000000000001";
const B = "clfi000000000000000000002";
const C = "clfi000000000000000000003";

const filters: TDashboardFilter[] = [
  { id: A, field: SOURCE, operator: "equals", label: "Source" },
  { id: B, field: "FeedbackRecords.valueText", operator: "contains", label: "Answer" },
  { id: C, field: "FeedbackRecords.ed_region", operator: "equals", label: "Region" },
];

describe("narrowWithFilters", () => {
  test("appends picks after the saved filters, keeping a saved top-level rule and nested groups as they are", () => {
    const saved: TChartQuery = {
      measures: ["FeedbackRecords.count"],
      filters: [
        { member: SOURCE, operator: "equals", values: ["Web", "Email"] },
        { or: [{ member: "FeedbackRecords.language", operator: "equals", values: ["en"] }, { and: [] }] },
      ],
    };
    const pick = { member: SOURCE, operator: "equals", values: ["App"] };

    expect(narrowWithFilters(saved, [pick]).filters).toEqual([...(saved.filters ?? []), pick]);
    expect(narrowWithFilters(saved, [])).toBe(saved);
    expect(narrowWithFilters({ measures: [] }, [pick]).filters).toEqual([pick]);
  });
});

describe("pickValuesOf", () => {
  test("keeps every value of a list filter, the first of a typed one, and none when blank", () => {
    expect(pickValuesOf(filters[0], ["Web", "App"])).toEqual(["Web", "App"]);
    expect(pickValuesOf(filters[1], ["late", "early"])).toEqual(["late"]);
    expect(pickValuesOf(filters[0], [" ", ""])).toBeNull();
    expect(pickValuesOf(filters[0], undefined)).toBeNull();
  });
});

describe("set and notSet", () => {
  const isSet: TDashboardFilter = { id: A, field: SOURCE, operator: "set", label: "Source" };

  test("apply with no pick, as a rule without values", () => {
    expect(pickValuesOf(isSet, undefined)).toEqual([]);
    expect(resolvePicksForDataset([isSet], {}, () => true, UTC_CLOCK).rules).toEqual([
      { member: SOURCE, operator: "set" },
    ]);
    expect(
      resolvePicksForDataset([{ ...isSet, operator: "notSet" }], {}, () => true, UTC_CLOCK).rules
    ).toEqual([{ member: SOURCE, operator: "notSet" }]);
  });

  test("refuse a pick, since they compare against nothing", () => {
    expect(findPickIssues([isSet], {})).toEqual([]);
    expect(findPickIssues([isSet], { [A]: ["Web"] })).toEqual([
      expect.objectContaining({ name: `picks[${A}]` }),
    ]);
  });

  test("a locked one applies on every read", () => {
    const locked = withLockedFilters([{ ...isSet, values: [] }], [], {});
    expect(resolvePicksForDataset(locked.filters, locked.picks, () => true, UTC_CLOCK).rules).toEqual([
      { member: SOURCE, operator: "set" },
    ]);
  });
});

describe("the no-value pick", () => {
  const is: TDashboardFilter = { id: A, field: SOURCE, operator: "equals", label: "Source" };
  const isNot: TDashboardFilter = { ...is, operator: "notEquals" };

  test("is any of the values or no value", () => {
    expect(toPickRule(is, ["Web", NO_VALUE_PICK], UTC_CLOCK)).toEqual({
      or: [
        { member: SOURCE, operator: "equals", values: ["Web"] },
        { member: SOURCE, operator: "notSet" },
      ],
    });
    expect(toPickRule(is, [NO_VALUE_PICK], UTC_CLOCK)).toEqual({ member: SOURCE, operator: "notSet" });
  });

  test("is not: has a value, and none of the others", () => {
    expect(toPickRule(isNot, ["Web", NO_VALUE_PICK], UTC_CLOCK)).toEqual({
      and: [
        { member: SOURCE, operator: "set" },
        { member: SOURCE, operator: "notEquals", values: ["Web"] },
      ],
    });
    expect(toPickRule(isNot, [NO_VALUE_PICK], UTC_CLOCK)).toEqual({ member: SOURCE, operator: "set" });
  });

  test("without it, a pick is the plain rule", () => {
    expect(toPickRule(is, ["Web"], UTC_CLOCK)).toEqual({
      member: SOURCE,
      operator: "equals",
      values: ["Web"],
    });
  });

  test("is refused as a real value anywhere but a list filter", () => {
    expect(findPickIssues([is], { [A]: [NO_VALUE_PICK] })).toEqual([]);
    const contains: TDashboardFilter = { ...is, operator: "contains" };
    expect(findPickIssues([contains], { [A]: [NO_VALUE_PICK] })).toEqual([
      expect.objectContaining({ name: `picks[${A}]` }),
    ]);
    const freeText: TDashboardFilter = { ...is, field: "FeedbackRecords.valueText" };
    expect(findPickIssues([freeText], { [A]: [NO_VALUE_PICK] })).toEqual([
      expect.objectContaining({ name: `picks[${A}]` }),
    ]);
  });
});

describe("embedded-data keys compared with a number", () => {
  const SEATS = "FeedbackRecords.ed_seats_0a1b2c3d";
  const above: TDashboardFilter = { id: A, field: SEATS, operator: "gt", label: "Seats" };

  test("go to Cube on the key's numeric twin; equals and set stay on the key's own member", () => {
    expect(toPickRule(above, ["10"], UTC_CLOCK)).toEqual({
      member: "FeedbackRecords.edn_seats_0a1b2c3d",
      operator: "gt",
      values: ["10"],
    });
    expect(toPickRule({ ...above, operator: "lte" }, ["2.5"], UTC_CLOCK)).toMatchObject({
      member: "FeedbackRecords.edn_seats_0a1b2c3d",
    });
    expect(toPickRule({ ...above, operator: "equals" }, ["10"], UTC_CLOCK)).toMatchObject({ member: SEATS });
    expect(toPickRule({ ...above, operator: "set" }, [], UTC_CLOCK)).toEqual({
      member: SEATS,
      operator: "set",
    });
  });

  test("take a finite number", () => {
    expect(findPickIssues([above], { [A]: ["10.5"] })).toEqual([]);
    for (const value of ["ten", "Infinity", "1e999", NO_VALUE_PICK]) {
      expect(findPickIssues([above], { [A]: [value] })).toEqual([
        { name: `picks[${A}]`, reason: expect.any(String) },
      ]);
    }
    // An embedded key's is / is not still picks from its values, as text.
    expect(findPickIssues([{ ...above, operator: "equals" }], { [A]: ["ten"] })).toEqual([]);
  });
});

describe("resolvePicksForDataset", () => {
  const hasField = (field: string) => field !== "FeedbackRecords.ed_region";

  test("turns picks into rules in filter order, drops unknown filters, and leaves the excepted one out", () => {
    const resolved = resolvePicksForDataset(
      filters,
      { [B]: ["late"], [A]: ["Web"], clfi000000000000000000099: ["x"] },
      hasField,
      UTC_CLOCK
    );
    expect(resolved).toEqual({
      rules: [
        { member: SOURCE, operator: "equals", values: ["Web"] },
        { member: "FeedbackRecords.valueText", operator: "contains", values: ["late"] },
      ],
      unfilterable: [],
    });
    expect(
      resolvePicksForDataset(filters, { [A]: ["Web"] }, hasField, { ...UTC_CLOCK, except: A }).rules
    ).toEqual([]);
  });

  test("marks a picked filter the dataset lacks as unfilterable, and ignores it when not picked", () => {
    expect(resolvePicksForDataset(filters, { [C]: ["North"] }, hasField, UTC_CLOCK).unfilterable).toEqual([
      filters[2],
    ]);
    expect(resolvePicksForDataset(filters, {}, hasField, UTC_CLOCK).unfilterable).toEqual([]);
  });

  test("marks a Sentiment pick that needs a value unfilterable on a chart that reads no text answer", () => {
    const sentiment: TDashboardFilter = {
      id: C,
      field: "FeedbackRecords.sentiment",
      operator: "equals",
      label: "Sentiment",
    };
    const notPositive: TDashboardFilter = { ...sentiment, id: B, operator: "notEquals" };
    const picks = { [C]: ["positive"], [B]: ["positive"] };
    const onNps = resolvePicksForDataset([sentiment, notPositive], picks, () => true, {
      ...UTC_CLOCK,
      excludesTextAnswers: true,
    });
    expect(onNps.unfilterable).toEqual([sentiment]);
    // "is not" keeps the records without a sentiment, so it still narrows the chart.
    expect(onNps.rules).toEqual([
      { member: "FeedbackRecords.sentiment", operator: "notEquals", values: ["positive"] },
    ]);
    // A chart that may read text answers is filtered as before.
    expect(resolvePicksForDataset([sentiment], picks, () => true, UTC_CLOCK).unfilterable).toEqual([]);
  });

  describe("on the response's topics (ENG-6989)", () => {
    const RESPONSE_TOPIC = "FeedbackRecords.responseTopic";
    const topicFilter: TDashboardFilter = {
      id: A,
      field: RESPONSE_TOPIC,
      operator: "equals",
      label: "Response topic",
    };
    const savedForPayments = [{ member: RESPONSE_TOPIC, operator: "equals", values: ["Payments"] }];
    const resolveOn = (savedFilters: unknown, picked: string[], filterList = [topicFilter]) =>
      resolvePicksForDataset(filterList, { [A]: picked, [B]: ["Login"] }, () => true, {
        ...UTC_CLOCK,
        savedFilters,
      });

    test("marks a pick of another topic unfilterable on a chart saved for one, instead of showing nothing", () => {
      expect(resolveOn(savedForPayments, ["Login"])).toEqual({ rules: [], unfilterable: [topicFilter] });
    });

    test("applies a pick whose topics nest with the chart's: within its list, or holding all of it", () => {
      expect(resolveOn(savedForPayments, ["Payments"]).rules).toEqual([
        { member: RESPONSE_TOPIC, operator: "equals", values: ["Payments"] },
      ]);
      expect(resolveOn(savedForPayments, ["Payments", "Login"]).unfilterable).toEqual([]);
    });

    test("applies a pick on a chart without a topic condition, or with set / notSet only", () => {
      expect(resolveOn(undefined, ["Login"]).unfilterable).toEqual([]);
      expect(resolveOn([{ member: RESPONSE_TOPIC, operator: "set" }], ["Login"]).unfilterable).toEqual([]);
      // A stored query is JSON: filters that are no array narrow nothing.
      expect(resolveOn({ not: "an array" }, ["Login"]).unfilterable).toEqual([]);
    });

    test("marks a later pick unfilterable when it clashes with an earlier one", () => {
      const second: TDashboardFilter = { ...topicFilter, id: B, label: "Locked topic" };
      expect(resolveOn(undefined, ["Payments"], [topicFilter, second])).toEqual({
        rules: [{ member: RESPONSE_TOPIC, operator: "equals", values: ["Payments"] }],
        unfilterable: [second],
      });
    });

    test("marks a Response subtopic pick unfilterable beside a saved Response topic condition of another topic", () => {
      const subtopic: TDashboardFilter = {
        ...topicFilter,
        field: "FeedbackRecords.responseSubtopic",
        label: "Response subtopic",
      };
      expect(resolveOn(savedForPayments, ["Login › Two-factor"], [subtopic]).unfilterable).toEqual([
        subtopic,
      ]);
    });

    test("applies a Response subtopic pick under the chart's own topic", () => {
      const subtopic: TDashboardFilter = {
        ...topicFilter,
        field: "FeedbackRecords.responseSubtopic",
        label: "Response subtopic",
      };
      expect(resolveOn(savedForPayments, ["Payments › Refunds"], [subtopic])).toEqual({
        rules: [
          { member: "FeedbackRecords.responseSubtopic", operator: "equals", values: ["Payments › Refunds"] },
        ],
        unfilterable: [],
      });
    });

    test("applies a pick of the chart's topic and Unclassified: a response with a topic has no empty row", () => {
      expect(resolveOn(savedForPayments, ["Payments", NO_VALUE_PICK]).unfilterable).toEqual([]);
      expect(resolveOn(savedForPayments, ["Login", NO_VALUE_PICK]).unfilterable).toEqual([topicFilter]);
    });

    test("applies a Response subtopic pick with Unclassified only where all of it can apply", () => {
      const subtopic: TDashboardFilter = {
        ...topicFilter,
        field: "FeedbackRecords.responseSubtopic",
        label: "Response subtopic",
      };
      // Payments answers in Refunds or without a subtopic.
      expect(
        resolveOn(savedForPayments, ["Payments › Refunds", NO_VALUE_PICK], [subtopic]).unfilterable
      ).toEqual([]);
      // No Payments answer is in Login › Two-factor: only the "Unclassified" half could apply, so it says so.
      expect(
        resolveOn(savedForPayments, ["Login › Two-factor", NO_VALUE_PICK], [subtopic]).unfilterable
      ).toEqual([subtopic]);
    });

    test("leaves picks on other fields alone", () => {
      const source: TDashboardFilter = { id: A, field: SOURCE, operator: "equals", label: "Source" };
      expect(resolveOn(savedForPayments, ["Web"], [source]).unfilterable).toEqual([]);
    });
  });

  test("applies nothing with no filters or no picks", () => {
    expect(resolvePicksForDataset([], { [A]: ["Web"] }, hasField, UTC_CLOCK)).toEqual({
      rules: [],
      unfilterable: [],
    });
  });
});
