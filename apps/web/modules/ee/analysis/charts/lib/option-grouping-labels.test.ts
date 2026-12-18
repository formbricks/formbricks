import {
  fieldIdFilter,
  fieldLabelFilter,
  givenWorkspace,
  groupByValueId,
  mocks,
  serveSurveys,
  singleSelect,
  surveyFindMany,
  surveyQuery,
  surveyWith,
} from "./__mocks__/option-grouping-fixtures";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveDatasetValueLabels, resolveOptionGrouping } from "./option-grouping";

describe("resolveDatasetValueLabels", () => {
  const delivery = {
    ...surveyWith(
      "survey-1",
      singleSelect("q1", "Delivery", [
        { id: "late", label: "Late" },
        { id: "other", label: "Somewhere else" },
      ])
    ),
    name: "Delivery survey",
    endings: [
      { id: "end-1", type: "endScreen", headline: { default: "<p>Thanks!</p>" } },
      { id: "end-2", type: "redirectToUrl", url: "https://example.com", label: "Shop" },
      { id: "end-3", type: "endScreen", headline: { default: "" } },
    ],
  };
  const elsewhere = {
    ...surveyWith("survey-2", singleSelect("q2", "Other dataset", [{ id: "secret", label: "Secret" }])),
    name: "Another dataset's survey",
    endings: [{ id: "end-9", type: "redirectToUrl", label: "Elsewhere" }],
  };

  beforeEach(() => {
    mocks.getFeedbackSourcesWithMappings.mockReset();
    mocks.getFeedbackSourcesWithMappings.mockResolvedValue([
      { feedbackDirectoryId: "dir-1", formbricksMappings: [{ elementId: "q1", surveyId: "survey-1" }] },
      { feedbackDirectoryId: "dir-2", formbricksMappings: [{ elementId: "q2", surveyId: "survey-2" }] },
    ]);
    serveSurveys([delivery, elsewhere]);
  });

  test("an answer's option reads its label, and the shared other bucket the generic Other", async () => {
    expect(await resolveDatasetValueLabels("FeedbackRecords.valueId", "ws-1", "dir-1")).toEqual({
      late: "Late",
      other: "Other",
    });
  });

  test("a source id reads its survey's name", async () => {
    expect(await resolveDatasetValueLabels("FeedbackRecords.sourceId", "ws-1", "dir-1")).toEqual({
      "survey-1": "Delivery survey",
    });
  });

  test("an ending reads its headline or a redirect's label; a blank one has none", async () => {
    expect(await resolveDatasetValueLabels("FeedbackRecords.metadataEndingId", "ws-1", "dir-1")).toEqual({
      "end-1": "Thanks!",
      "end-2": "Shop",
    });
  });

  test("never labels from a survey mapped into another dataset", async () => {
    const labels = await Promise.all(
      ["FeedbackRecords.valueId", "FeedbackRecords.sourceId", "FeedbackRecords.metadataEndingId"].map(
        (field) => resolveDatasetValueLabels(field, "ws-1", "dir-1")
      )
    );
    const all = Object.assign({}, ...labels);
    expect(all).not.toHaveProperty("secret");
    expect(all).not.toHaveProperty("survey-2");
    expect(all).not.toHaveProperty("end-9");
    for (const index of surveyFindMany.mock.calls.keys()) {
      expect(surveyQuery(index).id.in).not.toContain("survey-2");
    }
  });

  test("any other field has no labels, and reads nothing", async () => {
    expect(await resolveDatasetValueLabels("FeedbackRecords.sourceName", "ws-1", "dir-1")).toEqual({});
    expect(mocks.getFeedbackSourcesWithMappings).not.toHaveBeenCalled();
  });
});

// ENG-3758: label resolution read one survey per distinct mapped survey, one await after another.
describe("survey loads behind the label maps (ENG-3758)", () => {
  const SURVEY_COUNT = 25;
  const manySurveys = Array.from({ length: SURVEY_COUNT }, (_, i) => ({
    mapping: { elementId: `el-${i}`, surveyId: `survey-${i}`, customFieldLabel: null },
    survey: {
      ...surveyWith(
        `survey-${i}`,
        singleSelect(`el-${i}`, "Country", [{ id: `c-${i}`, label: `Country ${i}` }])
      ),
      name: `Survey ${i}`,
      endings: [{ id: `end-${i}`, type: "redirectToUrl", label: `Ending ${i}` }],
    },
  }));

  beforeEach(() => {
    vi.clearAllMocks();
    givenWorkspace(manySurveys);
  });

  test("an unpinned valueId grouping reads every distinct survey in one workspace-scoped query", async () => {
    const result = await resolveOptionGrouping(groupByValueId() as never, "workspace-1", "dir-1");

    expect(Object.keys(result.optionLabels ?? {})).toHaveLength(SURVEY_COUNT);
    expect(surveyFindMany).toHaveBeenCalledTimes(1);
    const where = surveyQuery(0);
    expect(where.workspaceId).toBe("workspace-1");
    expect([...where.id.in].sort()).toEqual(manySurveys.map((e) => e.survey.id).sort());
  });

  test("a fieldLabel filter matched across many surveys reads them in one query", async () => {
    const result = await resolveOptionGrouping(
      groupByValueId([fieldLabelFilter("Country")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(Object.keys(result.optionLabels ?? {})).toHaveLength(SURVEY_COUNT);
    expect(result.pinned).toBe(true);
    expect(surveyFindMany).toHaveBeenCalledTimes(1);
  });

  test("a fieldLabel filter that matches a custom label still reads its survey in the same query", async () => {
    givenWorkspace([
      ...manySurveys.slice(0, 3),
      {
        mapping: { elementId: "el-custom", surveyId: "survey-custom", customFieldLabel: "Country" },
        survey: surveyWith(
          "survey-custom",
          singleSelect("el-custom", "Where are you from?", [{ id: "c-custom", label: "Custom" }])
        ),
      },
      {
        mapping: { elementId: "el-renamed", surveyId: "survey-renamed", customFieldLabel: "Something else" },
        survey: surveyWith(
          "survey-renamed",
          singleSelect("el-renamed", "Country", [{ id: "c-x", label: "X" }])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldLabelFilter("Country")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(Object.keys(result.optionLabels ?? {})).toEqual(["c-0", "c-1", "c-2", "c-custom"]);
    expect(surveyFindMany).toHaveBeenCalledTimes(1);
    expect(surveyQuery(0).id.in).not.toContain("survey-renamed");
  });

  test.each([1, 10, 100])(
    "the survey query count stays at one as surveys and mappings grow (%i surveys, two mappings each)",
    async (surveyCount) => {
      const entries = Array.from({ length: surveyCount }, (_, i) => {
        const survey = {
          id: `grow-${i}`,
          blocks: [
            {
              id: `block-${i}`,
              elements: [
                singleSelect(`a-${i}`, "First", [{ id: `ca-${i}`, label: `A ${i}` }]),
                singleSelect(`b-${i}`, "Second", [{ id: `cb-${i}`, label: `B ${i}` }]),
              ],
            },
          ],
        };
        return [
          { mapping: { elementId: `a-${i}`, surveyId: survey.id, customFieldLabel: null }, survey },
          { mapping: { elementId: `b-${i}`, surveyId: survey.id, customFieldLabel: null }, survey },
        ];
      }).flat();
      givenWorkspace(entries);

      const result = await resolveOptionGrouping(groupByValueId() as never, "workspace-1", "dir-1");

      expect(Object.keys(result.optionLabels ?? {})).toHaveLength(surveyCount * 2);
      expect(surveyFindMany).toHaveBeenCalledTimes(1);
      expect(surveyQuery(0).id.in).toHaveLength(surveyCount);
    }
  );

  test("a fieldId filter reads only the pinned mapping's survey", async () => {
    await resolveOptionGrouping(groupByValueId([fieldIdFilter("el-3")]) as never, "workspace-1", "dir-1");

    expect(surveyFindMany).toHaveBeenCalledTimes(1);
    expect(surveyQuery(0).id.in).toEqual(["survey-3"]);
  });

  test.each(["FeedbackRecords.valueId", "FeedbackRecords.sourceId", "FeedbackRecords.metadataEndingId"])(
    "dataset value labels for %s read every survey in one query",
    async (field) => {
      const labels = await resolveDatasetValueLabels(field, "workspace-1", "dir-1");

      expect(Object.keys(labels)).toHaveLength(SURVEY_COUNT);
      expect(surveyFindMany).toHaveBeenCalledTimes(1);
    }
  );

  test("a mapping that names another workspace's survey contributes no labels", async () => {
    givenWorkspace([
      manySurveys[0],
      {
        mapping: { elementId: "el-foreign", surveyId: "survey-foreign", customFieldLabel: null },
        survey: {
          ...surveyWith(
            "survey-foreign",
            singleSelect("el-foreign", "Secret", [{ id: "c-secret", label: "Secret" }])
          ),
          workspaceId: "workspace-2",
        },
      },
    ]);

    const result = await resolveOptionGrouping(groupByValueId() as never, "workspace-1", "dir-1");

    expect(result.optionLabels).toEqual({ "c-0": "Country 0" });
    // The mock filters on whatever workspace the query names, so pin the clause itself too.
    expect(surveyQuery(0).workspaceId).toBe("workspace-1");
  });
});
