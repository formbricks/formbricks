import { describe, expect, test } from "vitest";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { TSurveyEnding } from "@formbricks/types/surveys/types";
import { DEFAULT_ENDING_CARD_BUTTON_LINK } from "@/lib/survey/default-ending-card";
import {
  type TExternalButtonSurveyContent,
  addsExternalCtaUrl,
  addsExternalEndingLink,
} from "./external-button-links";

const ending = (id: string, buttonLink?: string): TSurveyEnding => ({ id, type: "endScreen", buttonLink });

const withEndings = (...endings: TSurveyEnding[]): TExternalButtonSurveyContent => ({ endings });

const cta = (id: string, buttonExternal: boolean, buttonUrl?: string) => ({
  id,
  type: "cta",
  buttonExternal,
  buttonUrl,
});

const withElements = (...elements: unknown[]): TExternalButtonSurveyContent => ({
  blocks: [{ id: "b1", elements }] as unknown as TSurveyBlock[],
});

describe("addsExternalEndingLink", () => {
  test("flags a new ending link on a new survey", () => {
    expect(addsExternalEndingLink(withEndings(ending("e1", "https://a.example")), null)).toBe(true);
  });

  test("keeps an unchanged link the old survey already had", () => {
    const survey = withEndings(ending("e1", "https://a.example"));
    expect(addsExternalEndingLink(survey, survey)).toBe(false);
  });

  test("flags a changed link", () => {
    expect(
      addsExternalEndingLink(
        withEndings(ending("e1", "https://b.example")),
        withEndings(ending("e1", "https://a.example"))
      )
    ).toBe(true);
  });

  test("ignores the default ending card link, a missing link and missing endings", () => {
    expect(addsExternalEndingLink(withEndings(ending("e1", DEFAULT_ENDING_CARD_BUTTON_LINK)), null)).toBe(
      false
    );
    expect(addsExternalEndingLink(withEndings(ending("e1")), null)).toBe(false);
    expect(addsExternalEndingLink({}, null)).toBe(false);
  });
});

describe("addsExternalCtaUrl", () => {
  test("flags a new external CTA on a new survey", () => {
    expect(addsExternalCtaUrl(withElements(cta("q1", true, "https://a.example")), undefined)).toBe(true);
  });

  test("keeps an unchanged external CTA the old survey already had", () => {
    const survey = withElements(cta("q1", true, "https://a.example"));
    expect(addsExternalCtaUrl(survey, survey)).toBe(false);
  });

  test("flags a changed URL and a CTA that just became external", () => {
    expect(
      addsExternalCtaUrl(
        withElements(cta("q1", true, "https://b.example")),
        withElements(cta("q1", true, "https://a.example"))
      )
    ).toBe(true);
    expect(
      addsExternalCtaUrl(
        withElements(cta("q1", true, "https://a.example")),
        withElements(cta("q1", false, "https://a.example"))
      )
    ).toBe(true);
  });

  test("ignores internal CTAs and a survey without blocks", () => {
    expect(addsExternalCtaUrl(withElements(cta("q1", false)), null)).toBe(false);
    expect(addsExternalCtaUrl({}, null)).toBe(false);
  });
});
