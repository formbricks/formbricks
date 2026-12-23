import {
  givenWorkspace,
  mocks,
  serveSurveys,
  singleSelect,
  surveyWith,
} from "./__mocks__/option-grouping-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { pruneChartLabels, resolveOptionGrouping } from "./option-grouping";

describe("matrix label maps (ENG-3312)", () => {
  const matrix = {
    id: "el-matrix",
    type: "matrix",
    headline: { default: "How much do you agree?" },
    rows: [
      { id: "r-easy", label: { default: "It was easy" } },
      { id: "r-fast", label: { default: "It was fast" } },
    ],
    columns: [
      { id: "c-no", label: { default: "Disagree" } },
      { id: "c-mid", label: { default: "Neutral" } },
      { id: "c-yes", label: { default: "Agree" } },
    ],
  };
  const matrixQuery = (filters: unknown[] = []) => ({
    measures: ["FeedbackRecords.count"],
    dimensions: ["FeedbackRecords.fieldId", "FeedbackRecords.valueId"],
    filters,
  });
  const groupFilter = {
    member: "FeedbackRecords.fieldGroupLabel",
    operator: "equals",
    values: ["How much do you agree?"],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    givenWorkspace([
      {
        mapping: { elementId: "el-matrix", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith("survey-1", matrix),
      },
      {
        mapping: { elementId: "el-single", surveyId: "survey-2", customFieldLabel: null },
        survey: surveyWith("survey-2", singleSelect("el-single", "Country", [{ id: "c-de", label: "DE" }])),
      },
    ]);
  });

  test("a Field Group filter pins the matrix: statements and scale points in survey order", async () => {
    const result = await resolveOptionGrouping(matrixQuery([groupFilter]) as never, "workspace-1", "dir-1");

    expect(result.pinned).toBe(true);
    expect(Object.entries(result.fieldLabels ?? {})).toEqual([
      ["el-matrix__r-easy", "It was easy"],
      ["el-matrix__r-fast", "It was fast"],
    ]);
    expect(Object.keys(result.optionLabels ?? {})).toEqual(["c-no", "c-mid", "c-yes"]);
  });

  test("a pinned map is shipped whole, so an unpicked scale point still gets a column", async () => {
    const grouping = await resolveOptionGrouping(matrixQuery([groupFilter]) as never, "workspace-1", "dir-1");
    const rows = [{ "FeedbackRecords.fieldId": "el-matrix__r-easy", "FeedbackRecords.valueId": "c-yes" }];

    expect(Object.keys(pruneChartLabels(grouping, rows).optionLabels ?? {})).toEqual([
      "c-no",
      "c-mid",
      "c-yes",
    ]);
  });

  test("unpinned, the workspace-wide maps are pruned to the rows but keep survey order", async () => {
    const grouping = await resolveOptionGrouping(matrixQuery() as never, "workspace-1", "dir-1");
    const rows = [
      { "FeedbackRecords.fieldId": "el-matrix__r-fast", "FeedbackRecords.valueId": "c-yes" },
      { "FeedbackRecords.fieldId": "el-matrix__r-fast", "FeedbackRecords.valueId": "c-no" },
    ];

    expect(grouping.pinned).toBe(false);
    expect(pruneChartLabels(grouping, rows)).toEqual({
      optionLabels: { "c-no": "Disagree", "c-yes": "Agree" },
      fieldLabels: { "el-matrix__r-fast": "It was fast" },
    });
  });

  test("a same-headline matrix in another directory adds no rows or columns", async () => {
    const otherMatrix = {
      ...matrix,
      id: "el-other",
      rows: [{ id: "r-other", label: { default: "Only in directory B" } }],
      columns: [{ id: "c-other", label: { default: "B scale point" } }],
    };
    mocks.getFeedbackSourcesWithMappings.mockResolvedValue([
      {
        feedbackDirectoryId: "dir-1",
        formbricksMappings: [{ elementId: "el-matrix", surveyId: "survey-1", customFieldLabel: null }],
      },
      {
        feedbackDirectoryId: "dir-2",
        formbricksMappings: [{ elementId: "el-other", surveyId: "survey-3", customFieldLabel: null }],
      },
    ]);
    serveSurveys([surveyWith("survey-1", matrix), surveyWith("survey-3", otherMatrix)]);

    const result = await resolveOptionGrouping(matrixQuery([groupFilter]) as never, "workspace-1", "dir-1");

    expect(Object.keys(result.fieldLabels ?? {})).toEqual(["el-matrix__r-easy", "el-matrix__r-fast"]);
    expect(Object.keys(result.optionLabels ?? {})).toEqual(["c-no", "c-mid", "c-yes"]);
  });

  test("a filter on one statement's field id keeps only that statement", async () => {
    const result = await resolveOptionGrouping(
      matrixQuery([
        { member: "FeedbackRecords.fieldId", operator: "equals", values: ["el-matrix__r-fast"] },
      ]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.fieldLabels).toEqual({ "el-matrix__r-fast": "It was fast" });
    expect(Object.keys(result.optionLabels ?? {})).toEqual(["c-no", "c-mid", "c-yes"]);
  });

  test("grouping by fieldId alone resolves row labels without an option map", async () => {
    const result = await resolveOptionGrouping(
      { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.fieldId"], filters: [] },
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toBeUndefined();
    expect(Object.keys(result.fieldLabels ?? {})).toEqual(["el-matrix__r-easy", "el-matrix__r-fast"]);
  });
});
