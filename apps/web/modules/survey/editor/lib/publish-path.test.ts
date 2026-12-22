import { describe, expect, test } from "vitest";
import { getPublishedSurveyPath } from "./publish-path";

describe("getPublishedSurveyPath", () => {
  test("a published link survey lands on its Distributions tab, where its Survey link is", () => {
    expect(getPublishedSurveyPath({ workspaceId: "ws1", surveyId: "s1", type: "link" })).toBe(
      "/workspaces/ws1/surveys/s1/distributions?success=true"
    );
  });

  test("a published app survey lands on its summary", () => {
    expect(getPublishedSurveyPath({ workspaceId: "ws1", surveyId: "s1", type: "app" })).toBe(
      "/workspaces/ws1/surveys/s1/summary?success=true"
    );
  });
});
