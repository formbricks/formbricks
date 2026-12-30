import { describe, expect, test } from "vitest";
import { replaceFilterAt } from "./filter-state";
import {
  draftFromRule,
  draftToRule,
  getPopoverValueControl,
  groupFilterProperties,
  isMenuProperty,
  lockedFilterAsShown,
  quickFilterAsRule,
  ruleAsQuickFilter,
  searchMenuProperties,
  startsRule,
  switchDraftOperator,
} from "./simple-rule";
import type { TFilterProperty } from "./types";

const country: TFilterProperty = {
  id: "country",
  label: "Country",
  valueType: "string",
  group: "Embedded data",
  ruleOperators: ["equals", "notEquals", "contains", "isSet"],
  loadOptions: () => Promise.resolve({ options: [], hasMore: false }),
};
/** A list property: its is / is not take several values. */
const region: TFilterProperty = { ...country, id: "region", label: "Region", multiValueEquals: true };
const score: TFilterProperty = {
  id: "score",
  label: "Score",
  valueType: "number",
  ruleOperators: ["greaterThan", "lessThan", "isSet"],
};
const sentiment: TFilterProperty = {
  id: "sentiment",
  label: "Sentiment",
  valueType: "enum",
  quick: true,
  group: "AI",
  options: [{ label: "Positive", value: "positive" }],
};
const tags: TFilterProperty = {
  id: "tags",
  label: "Tags",
  valueType: "string",
  ruleOperators: ["includesOneOf"],
  options: [{ label: "Bug", value: "bug" }],
};
const archived: TFilterProperty = { id: "archived", label: "Archived", valueType: "enum", hidden: true };
const nothing: TFilterProperty = { id: "nothing", label: "Nothing", valueType: "string" };

describe("menu properties", () => {
  test("lists quick and rule properties, never hidden or unfilterable ones", () => {
    expect([country, score, sentiment, archived, nothing].filter(isMenuProperty)).toEqual([
      country,
      score,
      sentiment,
    ]);
  });

  test("only a property without a quick filter starts a rule", () => {
    expect(startsRule(country)).toBe(true);
    expect(startsRule(sentiment)).toBe(false);
    expect(startsRule({ ...sentiment, ruleOperators: ["equals"] })).toBe(false);
  });

  test("search matches the label or the group, ignoring case and spaces", () => {
    const all = [country, score, sentiment];
    expect(searchMenuProperties(all, "  sco ")).toEqual([score]);
    expect(searchMenuProperties(all, "EMBEDDED")).toEqual([country]);
    expect(searchMenuProperties(all, "")).toEqual(all);
    expect(searchMenuProperties(all, "zzz")).toEqual([]);
  });

  test("groups keep the order each group is first named, ungrouped under the default", () => {
    expect(groupFilterProperties([sentiment, country, score, tags], "Properties")).toEqual([
      { label: "AI", properties: [sentiment] },
      { label: "Embedded data", properties: [country] },
      { label: "Properties", properties: [score, tags] },
    ]);
  });
});

describe("rule drafts", () => {
  test("a new draft starts on the property's first operator", () => {
    expect(draftFromRule(country)).toEqual({ operator: "equals", value: "", values: [] });
  });

  test("an existing rule opens with its operator and values", () => {
    expect(draftFromRule(region, { property: "region", operator: "equals", values: ["DE", "FR"] })).toEqual({
      operator: "equals",
      value: "",
      values: ["DE", "FR"],
    });
    expect(draftFromRule(score, { property: "score", operator: "greaterThan", values: ["5"] })).toEqual({
      operator: "greaterThan",
      value: "5",
      values: [],
    });
  });

  test("an unfinished draft is no rule", () => {
    expect(draftToRule(country, { operator: "equals", value: "  ", values: [] })).toBeNull();
    expect(draftToRule(region, { operator: "equals", value: "", values: [] })).toBeNull();
    expect(draftToRule(score, { operator: "greaterThan", value: "abc", values: [] })).toBeNull();
    expect(draftToRule(country, { operator: "", value: "DE", values: [] })).toBeNull();
    expect(draftToRule(country, { operator: "startsWith", value: "DE", values: [] })).toBeNull();
  });

  test("a finished draft is its rule", () => {
    expect(draftToRule(country, { operator: "equals", value: " DE ", values: [] })).toEqual({
      property: "country",
      operator: "equals",
      values: ["DE"],
    });
    expect(draftToRule(region, { operator: "notEquals", value: "", values: ["DE", "DE", "FR"] })).toEqual({
      property: "region",
      operator: "notEquals",
      values: ["DE", "FR"],
    });
    expect(draftToRule(country, { operator: "isSet", value: "", values: [] })).toEqual({
      property: "country",
      operator: "isSet",
      values: [],
    });
  });

  test("switching operator keeps the value only while the control stays the same", () => {
    const single = { operator: "equals" as const, value: "DE", values: [] };
    expect(switchDraftOperator(country, single, "notEquals")).toEqual({ ...single, operator: "notEquals" });
    expect(switchDraftOperator(country, single, "contains")).toEqual({
      operator: "contains",
      value: "",
      values: [],
    });
    const list = { operator: "equals" as const, value: "", values: ["DE"] };
    expect(switchDraftOperator(region, list, "notEquals")).toEqual({ ...list, operator: "notEquals" });
    expect(switchDraftOperator(region, list, "contains")).toEqual({
      operator: "contains",
      value: "",
      values: [],
    });
    // A text field that suggests on partial matches picks on both, so "is" → "contains" keeps the text.
    const referrer: TFilterProperty = {
      id: "referrer",
      label: "Referrer",
      valueType: "string",
      loadOptions: () => Promise.resolve({ options: [], hasMore: false }),
      suggestOnTextRules: true,
    };
    const typed = { operator: "equals" as const, value: "https://ref.test", values: [] };
    expect(switchDraftOperator(referrer, typed, "contains")).toEqual({ ...typed, operator: "contains" });
  });

  test("the popover draws a control wherever the dialog would fall back to its own combobox", () => {
    expect(getPopoverValueControl(tags, "includesOneOf")).toBe("multiPicker");
    expect(getPopoverValueControl({ ...score, valueType: "string" }, "greaterThan")).toBe("text");
    expect(getPopoverValueControl(region, "equals")).toBe("multiPicker");
    expect(getPopoverValueControl(country, "equals")).toBe("picker");
    expect(getPopoverValueControl(score, "greaterThan")).toBe("number");
  });
});

describe("quick filters edited as rules", () => {
  const quickList: TFilterProperty = {
    ...sentiment,
    ruleOperators: ["equals", "notEquals", "isSet"],
    multiValueEquals: true,
  };
  const ticked = { property: "sentiment", operator: "in" as const, values: ["positive", "mixed"] };

  test("ticked values read as is any of them, where the property has that rule", () => {
    expect(quickFilterAsRule(quickList, ticked)).toEqual({ ...ticked, operator: "equals" });
    expect(quickFilterAsRule(sentiment, ticked)).toBeNull();
    expect(quickFilterAsRule({ ...quickList, multiValueEquals: false }, ticked)).toBeNull();
    expect(
      quickFilterAsRule(quickList, { property: "sentiment", operator: "preset", values: ["today"] })
    ).toBeNull();
  });

  test("a locked quick filter reads as the rule its own chip shows, with simple rules only", () => {
    const one = { property: "sentiment", operator: "in" as const, values: ["neutral"] };
    // Locked and own, the same filter reads "Sentiment is Neutral" (ENG-7062).
    expect(lockedFilterAsShown(quickList, one, true)).toEqual({ ...one, operator: "equals" });
    expect(lockedFilterAsShown(quickList, one, true)).toEqual(quickFilterAsRule(quickList, one));
    // Without simple rules, quick filters read "Sentiment: Neutral" locked and own alike.
    expect(lockedFilterAsShown(quickList, one, false)).toBe(one);
    // A quick filter with no such rule, and a rule, are shown as they are.
    expect(lockedFilterAsShown(sentiment, one, true)).toBe(one);
    const isNot = { ...one, operator: "notEquals" as const };
    expect(lockedFilterAsShown(quickList, isNot, true)).toBe(isNot);
  });

  test("a saved is goes back to ticked values; any other operator stays a rule", () => {
    expect(ruleAsQuickFilter(quickList, { ...ticked, operator: "equals" })).toEqual(ticked);
    const notSet = { property: "sentiment", operator: "isNotSet" as const, values: [] };
    expect(ruleAsQuickFilter(quickList, notSet)).toEqual(notSet);
    const isNot = { ...ticked, operator: "notEquals" as const };
    expect(ruleAsQuickFilter(quickList, isNot)).toEqual(isNot);
    expect(ruleAsQuickFilter(region, { property: "region", operator: "equals", values: ["DE"] })).toEqual({
      property: "region",
      operator: "equals",
      values: ["DE"],
    });
  });
});

describe("replaceFilterAt", () => {
  test("swaps only the filter at the index", () => {
    const a = { property: "a", operator: "isSet" as const, values: [] };
    const b = { property: "b", operator: "isSet" as const, values: [] };
    const c = { property: "c", operator: "isNotSet" as const, values: [] };
    expect(replaceFilterAt([a, b], 1, c)).toEqual([a, c]);
  });
});
