import { describe, expect, test } from "vitest";
import {
  type TRecontactOption,
  getDisplayIntervalDaysText,
  getRecontactOption,
  parseDisplayIntervalDays,
  pickRecontactOption,
} from "./recontact-option";

describe("getRecontactOption", () => {
  test.each([
    ["displayOnce", null, "displayOnce"],
    ["displayOnce", undefined, "displayOnce"],
    ["displayOnce", 30, "displayAtIntervals"],
    ["displaySome", null, "displaySome"],
    // Days beside another option don't count (ADR 0128).
    ["displayMultiple", 30, "displayMultiple"],
    ["respondMultiple", null, "respondMultiple"],
  ] as const)("%s with %s days is the %s option", (displayOption, displayIntervalDays, option) => {
    expect(getRecontactOption({ displayOption, displayIntervalDays })).toBe(option);
  });
});

describe("pickRecontactOption", () => {
  test("the interval option starts at 30 days", () => {
    expect(pickRecontactOption("displayAtIntervals", 5)).toEqual({
      displayOption: "displayOnce",
      displayIntervalDays: 30,
    });
  });

  test("a limited number of times sets the limit and clears the days", () => {
    expect(pickRecontactOption("displaySome", 5)).toEqual({
      displayOption: "displaySome",
      displayIntervalDays: null,
      displayLimit: 5,
    });
  });

  test.each<TRecontactOption>(["displayOnce", "displayMultiple", "respondMultiple"])(
    "%s clears the days",
    (option) => {
      expect(pickRecontactOption(option, 5)).toEqual({ displayOption: option, displayIntervalDays: null });
    }
  );
});

describe("parseDisplayIntervalDays", () => {
  test.each([
    ["1", 1],
    ["365", 365],
    ["45", 45],
    ["0", 1],
    ["-3", 1],
    ["366", 365],
    ["12.9", 12],
  ])("typing %j gives %i days", (typed, days) => {
    expect(parseDisplayIntervalDays(typed)).toBe(days);
  });

  // Reading a cleared field as 1 would put a "1" in it, and typing 45 next would make 145.
  test.each(["", " ", "abc"])("typing %j gives no days yet", (typed) => {
    expect(parseDisplayIntervalDays(typed)).toBeNull();
  });
});

describe("getDisplayIntervalDaysText", () => {
  test.each([
    ["the days when nothing is being typed", null, 30, "30"],
    ["a cleared field as empty", "", 30, ""],
    ["the typed number", "45", 45, "45"],
    ["a typed number out of range as typed", "400", 365, "400"],
    ["the days an undo brought back", "45", 30, "30"],
  ])("shows %s", (_name, typed, days, text) => {
    expect(getDisplayIntervalDaysText(typed, days)).toBe(text);
  });
});
