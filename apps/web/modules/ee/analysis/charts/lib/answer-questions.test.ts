import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  ANSWER_QUESTIONS_CACHE_TTL_MS,
  MAX_ANSWER_QUESTION_MAPPINGS,
  collectAnswerQuestions,
  collectDatasetQuestions,
  collectResponseTableQuestions,
  getAnswerQuestions,
} from "./answer-questions";

const { mockPrisma, mockWithCache } = vi.hoisted(() => ({
  mockPrisma: {
    feedbackSourceFormbricksMapping: { findMany: vi.fn() },
    survey: { findMany: vi.fn() },
  },
  mockWithCache: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: mockWithCache } }));

const choice = (id: string, label: string) => ({ id, label: { default: label } });
const select = (
  id: string,
  type: "multipleChoiceSingle" | "multipleChoiceMulti",
  headline: string,
  choices: string[]
) => ({
  id,
  type,
  headline: { default: headline },
  choices: choices.map((label) => choice(`opt_${label.toLowerCase()}`, label)),
});
const survey = (id: string, elements: unknown[]) => ({
  id,
  name: `Survey ${id}`,
  blocks: [{ id: `b-${id}`, elements }],
});
const mapping = (surveyId: string, elementId: string, customFieldLabel: string | null = null) => ({
  surveyId,
  elementId,
  customFieldLabel,
});

describe("collectAnswerQuestions (ENG-6637)", () => {
  test("has nothing to offer for a dataset without surveys", () => {
    expect(collectAnswerQuestions([], [])).toEqual([]);
  });

  test("offers each answerable question with its kind and the value keys its records store", () => {
    const surveys = [
      survey("s1", [
        select("q_delivery", "multipleChoiceSingle", "How was delivery?", ["Late", "Early"]),
        select("q_feat", "multipleChoiceMulti", "Which features?", ["Surveys", "Charts"]),
        { id: "q_nps", type: "nps", headline: { default: "Recommend us?" } },
        { id: "q_rating", type: "rating", headline: { default: "Rate us" }, scale: "star", range: 5 },
        { id: "q_csat", type: "csat", headline: { default: "Satisfied?" }, scale: "number", range: 5 },
        { id: "q_ces", type: "ces", headline: { default: "Effort" }, scale: "number", range: 7 },
        { id: "q_text", type: "openText", headline: { default: "Anything else?" } },
        { id: "q_matrix", type: "matrix", headline: { default: "Grid" }, rows: [], columns: [] },
      ]),
    ];
    const questions = collectAnswerQuestions(
      ["q_delivery", "q_feat", "q_nps", "q_rating", "q_csat", "q_ces", "q_text", "q_matrix"].map((id) =>
        mapping("s1", id)
      ),
      surveys
    );

    expect(questions.map(({ id, kind, label }) => ({ id, kind, label }))).toEqual([
      { id: "q_ces", kind: "number", label: "Effort" },
      { id: "q_delivery", kind: "choice", label: "How was delivery?" },
      { id: "q_rating", kind: "number", label: "Rate us" },
      { id: "q_nps", kind: "number", label: "Recommend us?" },
      { id: "q_csat", kind: "number", label: "Satisfied?" },
      { id: "q_feat", kind: "multi", label: "Which features?" },
    ]);
    const byId = Object.fromEntries(questions.map((question) => [question.id, question.options]));
    expect(byId.q_delivery).toEqual([
      { value: "opt_late", label: "Late" },
      { value: "opt_early", label: "Early" },
    ]);
    expect(byId.q_nps.map((option) => option.value)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
    ]);
    expect(byId.q_ces.map((option) => option.value)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  });

  test("merges a question id several surveys share, and keeps the first kind when they disagree", () => {
    const surveys = [
      survey("s1", [select("q_delivery", "multipleChoiceSingle", "Delivery", ["Late"])]),
      survey("s2", [select("q_delivery", "multipleChoiceSingle", "Delivery (US)", ["Late", "Lost"])]),
      survey("s3", [select("q_delivery", "multipleChoiceMulti", "Delivery issues", ["Damaged"])]),
    ];
    const [question, ...rest] = collectAnswerQuestions(
      [
        mapping("s1", "q_delivery", "Delivery speed"),
        mapping("s2", "q_delivery"),
        mapping("s3", "q_delivery"),
      ],
      surveys
    );

    expect(rest).toEqual([]);
    expect(question).toEqual({
      id: "q_delivery",
      label: "Delivery speed",
      kind: "choice",
      options: [
        { value: "opt_late", label: "Late" },
        { value: "opt_lost", label: "Lost" },
      ],
    });
  });

  test("skips mappings whose survey or element is gone", () => {
    expect(
      collectAnswerQuestions([mapping("gone", "q1"), mapping("s1", "gone")], [survey("s1", [])])
    ).toEqual([]);
  });
});

describe("getAnswerQuestions (C7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWithCache.mockImplementation(async (fn: () => Promise<unknown>) => fn());
  });

  test("is one short-lived cache entry per workspace and dataset, shared by the validator and the token", async () => {
    mockPrisma.feedbackSourceFormbricksMapping.findMany.mockResolvedValue([]);

    await expect(getAnswerQuestions("workspace-1", "frd-1")).resolves.toEqual([]);
    expect(mockWithCache).toHaveBeenCalledWith(
      expect.any(Function),
      "fb:analytics:frd-1:survey-questions-v2-workspace-1",
      ANSWER_QUESTIONS_CACHE_TTL_MS
    );
    expect(ANSWER_QUESTIONS_CACHE_TTL_MS).toBeLessThanOrEqual(5 * 60 * 1000);
  });

  test("reads a bounded number of mappings and only the fields it needs", async () => {
    mockPrisma.feedbackSourceFormbricksMapping.findMany.mockResolvedValue([mapping("s1", "q_delivery")]);
    mockPrisma.survey.findMany.mockResolvedValue([
      survey("s1", [select("q_delivery", "multipleChoiceSingle", "Delivery", ["Late"])]),
    ]);

    const questions = await getAnswerQuestions("workspace-1", "frd-1");

    expect(questions.map((question) => question.id)).toEqual(["q_delivery"]);
    expect(mockPrisma.feedbackSourceFormbricksMapping.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: MAX_ANSWER_QUESTION_MAPPINGS,
        select: { surveyId: true, elementId: true, customFieldLabel: true },
      })
    );
    expect(mockPrisma.survey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, name: true, blocks: true } })
    );
  });

  test("never queries surveys for a dataset without mappings", async () => {
    mockPrisma.feedbackSourceFormbricksMapping.findMany.mockResolvedValue([]);
    await getAnswerQuestions("workspace-1", "frd-1");
    expect(mockPrisma.survey.findMany).not.toHaveBeenCalled();
  });
});

describe("collectDatasetQuestions (ENG-7323)", () => {
  test("lists every mapped question whose records carry its own id, by label, once per id", () => {
    const surveys = [
      survey("s1", [
        select("q_delivery", "multipleChoiceSingle", "How was delivery?", ["Late"]),
        select("q_feat", "multipleChoiceMulti", "Which features?", ["Charts"]),
        { id: "q_nps", type: "nps", headline: { default: "Recommend us?" } },
        { id: "q_text", type: "openText", headline: { default: "Anything else?" } },
        { id: "q_matrix", type: "matrix", headline: { default: "Grid" }, rows: [], columns: [] },
        { id: "q_rank", type: "ranking", headline: { default: "Rank" }, choices: [] },
      ]),
      survey("s2", [{ id: "q_nps", type: "nps", headline: { default: "Würden Sie uns empfehlen?" } }]),
    ];
    const mappings = [
      ...["q_delivery", "q_feat", "q_nps", "q_text", "q_matrix", "q_rank"].map((id) => mapping("s1", id)),
      mapping("s2", "q_nps"),
    ];

    expect(collectDatasetQuestions(mappings, surveys)).toEqual([
      { id: "q_text", label: "Anything else?" },
      { id: "q_delivery", label: "How was delivery?" },
      { id: "q_nps", label: "Recommend us?" },
    ]);
  });

  test("lists a mapped form field by the label its records carry", () => {
    const surveys = [
      survey("s1", [
        {
          id: "form",
          type: "formFields",
          headline: { default: "About you" },
          fields: [
            { id: "company", label: { default: "Company" } },
            { id: "seats", label: { default: "Seats" } },
          ],
        },
      ]),
    ];
    const mappings = [mapping("s1", "form.company"), mapping("s1", "form.gone"), mapping("s1", "form")];
    expect(collectDatasetQuestions(mappings, surveys)).toEqual([{ id: "form.company", label: "Company" }]);
  });

  test("labels a question with its mapping's custom label", () => {
    const surveys = [survey("s1", [{ id: "q_text", type: "openText", headline: { default: "Anything?" } }])];
    expect(collectDatasetQuestions([mapping("s1", "q_text", "Comments")], surveys)).toEqual([
      { id: "q_text", label: "Comments" },
    ]);
  });
});

describe("collectResponseTableQuestions (ENG-8564)", () => {
  const element = (id: string, type: string, extra: object = {}) => ({
    id,
    type,
    headline: { default: `About ${id}` },
    ...extra,
  });

  test("offers every question whose records can be read, with the kind of answer it holds", () => {
    const types = {
      text: "openText",
      nps: "nps",
      csat: "csat",
      ces: "ces",
      rating: "rating",
      date: "date",
      choice: "multipleChoiceSingle",
      multi: "multipleChoiceMulti",
      matrix: "matrix",
      ranking: "ranking",
    };
    const ids = Object.keys(types);
    const elements = Object.entries(types).map(([id, type]) => element(id, type));
    const questions = collectResponseTableQuestions(
      [...ids, "consent", "picture", "gone"].map((id) => mapping("s1", id)),
      [survey("s1", [...elements, element("consent", "consent"), element("picture", "pictureSelection")])]
    );
    expect(Object.fromEntries(questions.map(({ id, answerType }) => [id, answerType]))).toEqual(
      Object.fromEntries(ids.map((id) => [id, id]))
    );
  });

  test("lists a question several surveys share once, with each survey, under its custom label", () => {
    const surveys = [survey("s1", [element("q", "nps")]), survey("s2", [element("q", "nps")])];
    expect(
      collectResponseTableQuestions([mapping("s1", "q", "Loyalty"), mapping("s2", "q")], surveys)
    ).toEqual([{ id: "q", label: "Loyalty", answerType: "nps", surveyNames: ["Survey s1", "Survey s2"] }]);
  });

  test("offers a form field by its own path, as text", () => {
    const form = element("form", "formFields", { fields: [{ id: "city", label: { default: "City" } }] });
    expect(collectResponseTableQuestions([mapping("s1", "form.city")], [survey("s1", [form])])).toMatchObject(
      [{ id: "form.city", label: "City", answerType: "text" }]
    );
  });
});
