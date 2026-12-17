import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  pruneChartLabels,
  pruneOptionLabels,
  resolveDatasetValueLabels,
  resolveOptionGrouping,
} from "./option-grouping";

const mocks = vi.hoisted(() => ({
  getFeedbackSourcesWithMappings: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/feedback-source/service", () => ({
  getFeedbackSourcesWithMappings: mocks.getFeedbackSourcesWithMappings,
}));

type TStoredSurvey = { id: string; workspaceId?: string };
type TSurveyQuery = { where: { id: { in: string[] }; workspaceId: string } };

const surveyFindMany = vi.mocked(prisma.survey.findMany, { partial: true, deep: true });
/** The `where` of the `index`-th survey query. */
const surveyQuery = (index: number) => (surveyFindMany.mock.calls[index][0] as TSurveyQuery).where;

/**
 * Serve `surveys` the way `prisma.survey.findMany` would for the label query: only the ids asked for,
 * and only those in the queried workspace. A survey without a `workspaceId` belongs to whichever
 * workspace asks.
 */
const serveSurveys = (surveys: TStoredSurvey[]) => {
  surveyFindMany.mockImplementation((args) => {
    const where = args?.where;
    const ids = where?.id;
    if (typeof ids !== "object" || !Array.isArray(ids.in))
      return Promise.reject(new Error("Expected a survey ID filter"));
    const requested = new Set(ids.in);
    return Promise.resolve(
      surveys.filter(
        (survey) =>
          requested.has(survey.id) && (survey.workspaceId ?? where?.workspaceId) === where?.workspaceId
      )
    );
  });
};

/** A survey carrying a single element, shaped the way getElementsFromBlocks reads it. */
const surveyWith = (id: string, element: Record<string, unknown>) => ({
  id,
  blocks: [{ id: `block-${id}`, elements: [element] }],
});

const singleSelect = (id: string, headline: string, choices: { id: string; label: string }[]) => ({
  id,
  type: "multipleChoiceSingle",
  headline: { default: headline },
  choices: choices.map((c) => ({ id: c.id, label: { default: c.label } })),
});

const multiSelect = (id: string, headline: string, choices: { id: string; label: string }[]) => ({
  ...singleSelect(id, headline, choices),
  type: "multipleChoiceMulti",
});

/** Wire the workspace's mappings and the surveys they point at. */
const givenWorkspace = (entries: { mapping: Record<string, unknown>; survey: TStoredSurvey }[]) => {
  mocks.getFeedbackSourcesWithMappings.mockResolvedValue([
    { feedbackDirectoryId: "dir-1", formbricksMappings: entries.map((e) => e.mapping) },
  ]);
  serveSurveys(entries.map((e) => e.survey));
};

const groupByValueId = (filters: unknown[] = []) => ({
  measures: ["FeedbackRecords.count"],
  dimensions: ["FeedbackRecords.valueId"],
  filters,
});

const fieldIdFilter = (value: string) => ({
  member: "FeedbackRecords.fieldId",
  operator: "equals",
  values: [value],
});

const fieldLabelFilter = (value: string) => ({
  member: "FeedbackRecords.fieldLabel",
  operator: "equals",
  values: [value],
});

describe("resolveOptionGrouping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("leaves a query that groups by neither value dimension untouched", async () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      dimensions: ["FeedbackRecords.fieldLabel"],
      filters: [],
    };

    const result = await resolveOptionGrouping(query, "workspace-1", "dir-1");

    expect(result.optionLabels).toBeUndefined();
    expect(result.rewrittenQuery).toBe(query);
    expect(mocks.getFeedbackSourcesWithMappings).not.toHaveBeenCalled();
  });

  test("labels a single-select pinned by an exact fieldId filter", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-single", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith(
          "survey-1",
          singleSelect("el-single", "Nationality", [
            { id: "c-in", label: "India" },
            { id: "c-nl", label: "Netherlands" },
          ])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-single")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "c-in": "India", "c-nl": "Netherlands" });
  });

  // ENG-3140: multi-select and matrix records store field_id as `${elementId}__${optionId}`, so a
  // Field ID filter never equalled the mapping's elementId and the whole map was dropped.
  test("labels a multi-select pinned by a per-option fieldId (elementId__optionId)", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-multi", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith(
          "survey-1",
          multiSelect("el-multi", "Sports followed", [
            { id: "c-cricket", label: "Cricket" },
            { id: "c-hockey", label: "Hockey" },
          ])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-multi__c-cricket")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "c-cricket": "Cricket", "c-hockey": "Hockey" });
  });

  // ENG-3140: the old ambiguity guard returned undefined when 2+ mappings shared a field label,
  // which is exactly the Asia Cup shape — the same question asked across several surveys.
  test("merges labels from every mapping sharing the filtered field label", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-a", surveyId: "survey-a", customFieldLabel: null },
        survey: surveyWith("survey-a", singleSelect("el-a", "Nationality", [{ id: "c-in", label: "India" }])),
      },
      {
        mapping: { elementId: "el-b", surveyId: "survey-b", customFieldLabel: null },
        survey: surveyWith(
          "survey-b",
          singleSelect("el-b", "Nationality", [{ id: "c-pk", label: "Pakistan" }])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldLabelFilter("Nationality")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "c-in": "India", "c-pk": "Pakistan" });
  });

  // ENG-3140: free-text "other" answers are ingested under the stable "other" value_id. Editor-built
  // surveys carry a choice with that id, but an element that only sets otherOptionPlaceholder does
  // not — and that bucket used to render the bare id.
  test("labels the free-text other bucket when the element carries no explicit other choice", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-single", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith("survey-1", {
          ...singleSelect("el-single", "Nationality", [{ id: "c-in", label: "India" }]),
          otherOptionPlaceholder: { default: "Please specify" },
        }),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-single")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "c-in": "India", other: "Other" });
  });

  test("prefers the survey's own other-choice label over the fallback", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-single", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith(
          "survey-1",
          singleSelect("el-single", "Nationality", [
            { id: "c-in", label: "India" },
            { id: "other", label: "Somewhere else" },
          ])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-single")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "c-in": "India", other: "Somewhere else" });
  });

  // CodeRabbit on #9235: every choice element writes its free-text bucket under the same "other"
  // id, so a workspace-wide map holds one entry shared by every question in it. Taking the first
  // survey's wording printed "Somewhere else" against a question that worded its own differently.
  test("labels the shared other bucket generically when no filter pins a question", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-a", surveyId: "survey-a", customFieldLabel: null },
        survey: surveyWith(
          "survey-a",
          singleSelect("el-a", "Nationality", [
            { id: "c-in", label: "India" },
            { id: "other", label: "Somewhere else" },
          ])
        ),
      },
      {
        mapping: { elementId: "el-b", surveyId: "survey-b", customFieldLabel: null },
        survey: surveyWith(
          "survey-b",
          singleSelect("el-b", "Referral source", [
            { id: "c-friend", label: "A friend" },
            { id: "other", label: "Another way entirely" },
          ])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(groupByValueId() as never, "workspace-1", "dir-1");

    expect(result.optionLabels?.other).toBe("Other");
    // The ids that *can* be attributed are still labelled from their own survey.
    expect(result.optionLabels).toMatchObject({ "c-in": "India", "c-friend": "A friend" });
  });

  test("keeps a pinned question's own other wording, which is attributable", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-a", surveyId: "survey-a", customFieldLabel: null },
        survey: surveyWith(
          "survey-a",
          singleSelect("el-a", "Nationality", [
            { id: "c-in", label: "India" },
            { id: "other", label: "Somewhere else" },
          ])
        ),
      },
      {
        mapping: { elementId: "el-b", surveyId: "survey-b", customFieldLabel: null },
        survey: surveyWith(
          "survey-b",
          singleSelect("el-b", "Referral source", [{ id: "other", label: "Another way entirely" }])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-a")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels?.other).toBe("Somewhere else");
  });

  // ENG-3140: matrix records store the matched *column* id in value_id.
  test("labels a matrix by its column ids", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-matrix", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith("survey-1", {
          id: "el-matrix",
          type: "matrix",
          headline: { default: "Rate each area" },
          rows: [{ id: "r-1", label: { default: "Support" } }],
          columns: [
            { id: "col-good", label: { default: "Good" } },
            { id: "col-bad", label: { default: "Bad" } },
          ],
        }),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-matrix__r-1")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toEqual({ "col-good": "Good", "col-bad": "Bad" });
  });

  // ENG-3140: with no field filter at all the resolver used to give up, which is the reported
  // dashboard's shape. Ids are cuids, so labelling from the whole workspace cannot mislabel.
  test("falls back to the whole workspace when a valueId grouping pins no mapping", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-a", surveyId: "survey-a", customFieldLabel: null },
        survey: surveyWith("survey-a", singleSelect("el-a", "Nationality", [{ id: "c-in", label: "India" }])),
      },
      {
        mapping: { elementId: "el-b", surveyId: "survey-b", customFieldLabel: null },
        survey: surveyWith(
          "survey-b",
          multiSelect("el-b", "Sports followed", [{ id: "c-cricket", label: "Cricket" }])
        ),
      },
    ]);

    const result = await resolveOptionGrouping(groupByValueId() as never, "workspace-1", "dir-1");

    expect(result.optionLabels).toEqual({ "c-in": "India", "c-cricket": "Cricket" });
  });

  test("does not widen to the whole workspace for a valueText grouping", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-a", surveyId: "survey-a", customFieldLabel: null },
        survey: surveyWith("survey-a", singleSelect("el-a", "Nationality", [{ id: "c-in", label: "India" }])),
      },
    ]);

    const result = await resolveOptionGrouping(
      {
        measures: ["FeedbackRecords.count"],
        dimensions: ["FeedbackRecords.valueText"],
        filters: [],
      },
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toBeUndefined();
    expect(surveyFindMany).not.toHaveBeenCalled();
  });

  test("omits optionLabels when the pinned element carries no option ids", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-open", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith("survey-1", {
          id: "el-open",
          type: "openText",
          headline: { default: "Anything else?" },
        }),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-open")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toBeUndefined();
  });

  // Ranking stores the rank in value_number and picture selection falls through the generic path,
  // so neither writes a value_id — there is no bucket for this resolver to label.
  test("omits optionLabels for a ranking element, which stores no value_id", async () => {
    givenWorkspace([
      {
        mapping: { elementId: "el-rank", surveyId: "survey-1", customFieldLabel: null },
        survey: surveyWith("survey-1", {
          id: "el-rank",
          type: "ranking",
          headline: { default: "Rank these" },
          choices: [
            { id: "c-1", label: { default: "First" } },
            { id: "c-2", label: { default: "Second" } },
          ],
        }),
      },
    ]);

    const result = await resolveOptionGrouping(
      groupByValueId([fieldIdFilter("el-rank__c-1")]) as never,
      "workspace-1",
      "dir-1"
    );

    expect(result.optionLabels).toBeUndefined();
  });
});

describe("pruneOptionLabels", () => {
  const labels = { "c-in": "India", "c-pk": "Pakistan", "c-unrelated": "From another survey" };

  test("keeps only the labels the returned rows actually render", () => {
    const rows = [
      { "FeedbackRecords.valueId": "c-in", "FeedbackRecords.count": 12 },
      { "FeedbackRecords.valueId": "c-pk", "FeedbackRecords.count": 7 },
    ];

    expect(pruneOptionLabels(groupByValueId() as never, rows, labels)).toEqual({
      "c-in": "India",
      "c-pk": "Pakistan",
    });
  });

  test("passes the map through untouched for a grouping that carries no value_id", () => {
    const query = {
      measures: ["FeedbackRecords.count"],
      dimensions: ["FeedbackRecords.valueText"],
      filters: [],
    };

    expect(pruneOptionLabels(query as never, [{ "FeedbackRecords.valueText": "India" }], labels)).toBe(
      labels
    );
  });

  test("drops the map entirely when no row matches it", () => {
    const rows = [{ "FeedbackRecords.valueId": "c-gone", "FeedbackRecords.count": 1 }];

    expect(pruneOptionLabels(groupByValueId() as never, rows, labels)).toBeUndefined();
  });
});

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
