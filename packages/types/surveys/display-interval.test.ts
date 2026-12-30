import { describe, expect, test } from "vitest";
import {
  ZSurveyDisplayIntervalDays,
  clearUnusedDisplayInterval,
  getDisplayIntervalDays,
} from "./display-interval";
import { ZSurveyBase } from "./types";

describe("ZSurveyDisplayIntervalDays", () => {
  test.each([1, 30, 365, null])("takes %j", (days) => {
    expect(ZSurveyDisplayIntervalDays.safeParse(days).success).toBe(true);
  });

  test.each([0, -1, 366, 1.5, "30", Number.NaN])("refuses %j", (days) => {
    expect(ZSurveyDisplayIntervalDays.safeParse(days).success).toBe(false);
  });

  test("is what a survey is held to, and a survey may leave it out", () => {
    const field = ZSurveyBase.shape.displayIntervalDays;

    expect(field.safeParse(undefined).success).toBe(true);
    expect(field.safeParse(30).success).toBe(true);
    expect(field.safeParse(366).success).toBe(false);
  });
});

describe("getDisplayIntervalDays", () => {
  test("is the days of a displayOnce survey", () => {
    expect(getDisplayIntervalDays({ displayOption: "displayOnce", displayIntervalDays: 30 })).toBe(30);
    expect(getDisplayIntervalDays({ displayOption: "displayOnce", displayIntervalDays: null })).toBeNull();
    expect(getDisplayIntervalDays({ displayOption: "displayOnce" })).toBeNull();
  });

  test.each(["displayMultiple", "displaySome", "respondMultiple"] as const)(
    "is empty with %s, whatever is stored",
    (displayOption) => {
      expect(getDisplayIntervalDays({ displayOption, displayIntervalDays: 30 })).toBeNull();
    }
  );
});

describe("clearUnusedDisplayInterval", () => {
  test("empties the days of any other option, also when they are left out", () => {
    expect(clearUnusedDisplayInterval({ displayOption: "displaySome", displayIntervalDays: 30 })).toEqual({
      displayOption: "displaySome",
      displayIntervalDays: null,
    });
    expect(clearUnusedDisplayInterval({ displayOption: "respondMultiple" })).toEqual({
      displayOption: "respondMultiple",
      displayIntervalDays: null,
    });
  });

  test("leaves everything else as it is", () => {
    const interval = { name: "NPS", displayOption: "displayOnce", displayIntervalDays: 30 } as const;
    // Left out, the days are unchanged: a write then keeps the stored ones.
    const once = { displayOption: "displayOnce" } as const;
    const noOption = { name: "NPS", displayIntervalDays: 30 };

    expect(clearUnusedDisplayInterval(interval)).toEqual(interval);
    expect(clearUnusedDisplayInterval(once)).toEqual(once);
    expect(clearUnusedDisplayInterval(noOption)).toEqual(noOption);
  });
});
