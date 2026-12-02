import { describe, expect, test } from "vitest";
import { getNormalizedVisibility, normalizeSurveyFilters, shouldWarnBeforeEditing } from "./utils";

describe("normalizeSurveyFilters", () => {
  test("returns the normalized default filters when input is empty", () => {
    expect(normalizeSurveyFilters(undefined)).toEqual({
      name: "",
      status: [],
      type: [],
      visibility: [],
      owner: [],
      sortBy: "relevance",
    });
  });

  test("trims names, removes unsupported fields, and sorts filter arrays", () => {
    expect(
      normalizeSurveyFilters({
        name: "  Customer feedback  ",
        createdBy: ["you"],
        status: ["paused", "draft", "paused"],
        type: ["link", "app", "link"],
        visibility: ["workspace", "private", "restricted", "workspace"],
        owner: [],
        sortBy: "name",
      } as Parameters<typeof normalizeSurveyFilters>[0])
    ).toEqual({
      name: "Customer feedback",
      status: ["draft", "paused"],
      type: ["app", "link"],
      visibility: ["restricted", "workspace"],
      owner: [],
      sortBy: "name",
    });
  });

  test("drops type filters when the workspace channel is link-only", () => {
    expect(
      normalizeSurveyFilters(
        {
          name: "",
          status: [],
          type: ["app", "link"],
          visibility: [],
          owner: [],
          sortBy: "updatedAt",
        },
        "link"
      )
    ).toEqual({
      name: "",
      status: [],
      type: [],
      visibility: [],
      owner: [],
      sortBy: "updatedAt",
    });
  });
});

describe("getNormalizedVisibility", () => {
  test("keeps known values, dedupes and sorts them", () => {
    expect(getNormalizedVisibility(["workspace", "restricted", "workspace"])).toEqual([
      "restricted",
      "workspace",
    ]);
  });

  test("drops unknown values and non-arrays", () => {
    expect(getNormalizedVisibility(["private", 1, null])).toEqual([]);
    expect(getNormalizedVisibility("restricted")).toEqual([]);
    expect(getNormalizedVisibility(undefined)).toEqual([]);
  });
});

describe("shouldWarnBeforeEditing", () => {
  // List rows as the overview has them: the list shows the completed count, the warning reads all responses.
  const partialOnly = { responseCount: 2, completedResponseCount: 0 };
  const someCompleted = { responseCount: 11, completedResponseCount: 5 };
  const noResponses = { responseCount: 0, completedResponseCount: 0 };

  test("warns for a survey whose only responses are partial, though the list reads 0", () => {
    expect(shouldWarnBeforeEditing(partialOnly)).toBe(true);
  });

  test("warns for a survey with completed responses", () => {
    expect(shouldWarnBeforeEditing(someCompleted)).toBe(true);
  });

  test("lets a survey without responses be edited straight away", () => {
    expect(shouldWarnBeforeEditing(noResponses)).toBe(false);
  });
});
