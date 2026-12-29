import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { formatRecontactOptions } from "./recontact-summary-text";
import { getRecontactSummary } from "./settings-cards";

// Echoes the key's last part and its values, so the test reads which text was picked.
const t = ((key: string, values?: Record<string, unknown>) =>
  `${key.split(".").at(-1)}${values ? JSON.stringify(values) : ""}`) as unknown as TFunction;

const format = (survey: Parameters<typeof getRecontactSummary>[0]): string => {
  const summary = getRecontactSummary(survey, false);
  if (summary.kind !== "options") throw new Error("expected options");
  return formatRecontactOptions(summary, t);
};

describe("formatRecontactOptions", () => {
  test.each([
    [
      { displayOption: "displayOnce", displayLimit: null, recontactDays: null },
      "shown_once · workspace_cooldown",
    ],
    [
      { displayOption: "displayOnce", displayIntervalDays: 30, displayLimit: null, recontactDays: null },
      'every_n_days_until_they_respond{"count":30} · workspace_cooldown',
    ],
    // Days beside another option don't count (ADR 0126).
    [
      { displayOption: "displayMultiple", displayIntervalDays: 30, displayLimit: null, recontactDays: null },
      "until_they_respond · workspace_cooldown",
    ],
    [
      { displayOption: "displaySome", displayLimit: 3, recontactDays: 0 },
      'shown_up_to{"count":3} · no_cooldown',
    ],
    [
      { displayOption: "displayMultiple", displayLimit: null, recontactDays: 7 },
      'until_they_respond · cooldown_days{"count":7}',
    ],
    [
      { displayOption: "respondMultiple", displayLimit: null, recontactDays: null },
      "while_conditions_match · workspace_cooldown",
    ],
  ] as const)("says %j in one line", (survey, expected) => {
    expect(format(survey)).toBe(expected);
  });
});
