import { describe, expect, test } from "vitest";
import { getSurveyLinkPath, getSurveyLinkUrl } from "./survey-link";

describe("getSurveyLinkPath", () => {
  test("is the link page's path for the ID", () => {
    expect(getSurveyLinkPath("clsurvey123")).toBe("/s/clsurvey123");
  });
});

describe("getSurveyLinkUrl", () => {
  test("puts the link page's path on the public domain", () => {
    expect(getSurveyLinkUrl("https://surveys.example.com", "clsurvey123")).toBe(
      "https://surveys.example.com/s/clsurvey123"
    );
  });

  test("keeps a public domain served under a sub-path", () => {
    expect(getSurveyLinkUrl("https://example.com/formbricks", "clsurvey123")).toBe(
      "https://example.com/formbricks/s/clsurvey123"
    );
  });
});
