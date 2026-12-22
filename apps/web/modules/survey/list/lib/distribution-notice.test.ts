import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import enUS from "@/locales/en-US.json";
import { getCopySourceDistributionNotice, getDistributionCopyNotice } from "./distribution-notice";

// The en-US wording itself, so the test reads the sentence as a user sees it.
const t = ((key: string) =>
  String(
    key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], enUS)
  )) as unknown as TFunction;

describe("getDistributionCopyNotice", () => {
  test("says the copy left the source's other distributions behind", () => {
    const copy = { id: "s1", workspaceId: "w1", distributionNotice: "survey_link_only" as const };

    expect(getDistributionCopyNotice(copy, t)).toBe(
      "Copied with its Survey link only. The original survey's other distributions weren't copied."
    );
  });

  test("says nothing when the source had only its Survey link", () => {
    expect(getDistributionCopyNotice({ id: "s1", workspaceId: "w1" }, t)).toBeNull();
  });
});

// Before the copy, in the copy dialog: the survey's first page of distributions, Survey link first.
describe("getCopySourceDistributionNotice", () => {
  test("warns when the survey has a distribution besides its Survey link", () => {
    expect(getCopySourceDistributionNotice([{ isSurveyLink: true }, { isSurveyLink: false }], t)).toBe(
      "This survey has more distributions than its Survey link. Copies get a new Survey link with the same settings, and none of the others."
    );
  });

  test("says nothing for a survey with only its Survey link, an app survey, or while loading", () => {
    expect(getCopySourceDistributionNotice([{ isSurveyLink: true }], t)).toBeNull();
    expect(getCopySourceDistributionNotice([], t)).toBeNull();
    expect(getCopySourceDistributionNotice(undefined, t)).toBeNull();
  });
});
