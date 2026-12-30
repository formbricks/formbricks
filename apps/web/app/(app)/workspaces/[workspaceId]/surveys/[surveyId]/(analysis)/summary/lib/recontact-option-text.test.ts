import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { getRecontactOptionName } from "./recontact-option-text";

// Echoes the key's last part and its values, so the test reads which text was picked.
const t = ((key: string, values?: Record<string, unknown>) =>
  `${key.split(".").at(-1)}${values ? JSON.stringify(values) : ""}`) as unknown as TFunction;

describe("getRecontactOptionName", () => {
  test.each([
    [{ displayOption: "displayOnce", displayIntervalDays: null }, "show_only_once"],
    [{ displayOption: "displayOnce" }, "show_only_once"],
    [
      { displayOption: "displayOnce", displayIntervalDays: 30 },
      'every_n_days_until_they_respond{"count":30}',
    ],
    [{ displayOption: "displaySome" }, "show_multiple_times"],
    // Days beside another option don't count (ADR 0128).
    [{ displayOption: "displayMultiple", displayIntervalDays: 30 }, "until_they_submit_a_response"],
    [{ displayOption: "respondMultiple" }, "keep_showing_while_conditions_match"],
  ] as const)("names %j", (survey, expected) => {
    expect(getRecontactOptionName(survey, t)).toBe(expected);
  });
});
