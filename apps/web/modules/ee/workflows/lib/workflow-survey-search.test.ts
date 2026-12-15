import { describe, expect, test } from "vitest";
import {
  WORKFLOW_SURVEY_SEARCH_PAGE_SIZE,
  buildWorkflowSurveySearchQuery,
  toWorkflowSurveyOption,
  withPickedSurvey,
} from "./workflow-survey-search";

describe("buildWorkflowSurveySearchQuery", () => {
  test("asks for one page of the best matches, by name, without counting every survey", () => {
    const query = buildWorkflowSurveySearchQuery({ workspaceId: "ws1", search: "delivery", linkOnly: false });
    expect(Object.fromEntries(query)).toEqual({
      workspaceId: "ws1",
      limit: String(WORKFLOW_SURVEY_SEARCH_PAGE_SIZE),
      includeTotalCount: "false",
      sortBy: "relevance",
      "filter[name][contains]": "delivery",
    });
  });

  test("a Create invite step lists link surveys only; an empty search sends no name filter", () => {
    const query = buildWorkflowSurveySearchQuery({ workspaceId: "ws1", search: "", linkOnly: true });
    expect(query.get("filter[type][in]")).toBe("link");
    expect(query.has("filter[name][contains]")).toBe(false);
  });
});

describe("toWorkflowSurveyOption", () => {
  test("keeps what the picker needs, and reads an unknown visibility as none", () => {
    expect(
      toWorkflowSurveyOption({ id: "s1", name: "CSAT", type: "link", visibility: "restricted", blocks: [] })
    ).toEqual({
      id: "s1",
      name: "CSAT",
      type: "link",
      visibility: "restricted",
    });
    expect(toWorkflowSurveyOption({ id: "s2", name: "", type: "app", visibility: "other" })).toEqual({
      id: "s2",
      name: "s2",
      type: "app",
      visibility: null,
    });
  });

  test("a row without an id is no option", () => {
    expect(toWorkflowSurveyOption({ name: "No id" })).toBeNull();
    expect(toWorkflowSurveyOption(null)).toBeNull();
  });
});

describe("withPickedSurvey", () => {
  const one = { id: "s1", name: "One", type: "link", visibility: null };
  const two = { id: "s2", name: "Two", type: "link", visibility: null };

  test("keeps the picked survey listed first, also when the search didn't return it", () => {
    expect(withPickedSurvey([two], one)).toEqual([one, two]);
  });

  test("lists the picked survey once when the search returned it too", () => {
    expect(withPickedSurvey([two, one], one)).toEqual([one, two]);
    expect(withPickedSurvey([two], null)).toEqual([two]);
  });
});
