import { type TSummaryResponse, asSummaryOf } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
  surveyFlowFixtureNotShown,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary, getSurveySummaryDropOff } from "./surveySummary";

describe("CES question type tests", () => {
  test("getElementSummary correctly processes CES question with valid responses (range 5)", async () => {
    const question = {
      id: "ces-q1",
      type: TSurveyElementTypeEnum.CES,
      headline: { default: "How easy was it?" },
      required: true,
      scale: "number",
      range: 5,
      lowerLabel: { default: "Very difficult" },
      upperLabel: { default: "Very easy" },
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "ces-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "ces-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "ces-q1": 2 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "ces-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "ces-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CES);
    expect(entry.responseCount).toBe(4);

    // CES = average = (5 + 4 + 2 + 3) / 4 = 3.5
    expect(entry.average).toBe(3.5);

    // Verify choice distribution
    const rating5 = entry.choices.find((c) => c.rating === 5);
    expect(rating5?.count).toBe(1);
    expect(rating5?.percentage).toBe(25);

    const rating4 = entry.choices.find((c) => c.rating === 4);
    expect(rating4?.count).toBe(1);
    expect(rating4?.percentage).toBe(25);

    const rating3 = entry.choices.find((c) => c.rating === 3);
    expect(rating3?.count).toBe(1);
    expect(rating3?.percentage).toBe(25);

    const rating2 = entry.choices.find((c) => c.rating === 2);
    expect(rating2?.count).toBe(1);
    expect(rating2?.percentage).toBe(25);

    expect(entry.dismissed.count).toBe(0);

    // CES has no csat field
    expect((entry as Record<string, unknown>).csat).toBeUndefined();
  });

  test("getElementSummary correctly processes CES question with range 7", async () => {
    const question = {
      id: "ces-q1",
      type: TSurveyElementTypeEnum.CES,
      headline: { default: "How easy was it?" },
      required: true,
      scale: "number",
      range: 7,
      lowerLabel: { default: "Very difficult" },
      upperLabel: { default: "Very easy" },
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { "ces-q1": 7 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r2",
        data: { "ces-q1": 6 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r3",
        data: { "ces-q1": 1 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "ces-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CES);
    expect(entry.responseCount).toBe(3);

    // CES average = (7 + 6 + 1) / 3 = 4.67
    expect(entry.average).toBe(4.67);

    // Verify 7 choices exist (range 7)
    expect(entry.choices).toHaveLength(7);
  });

  test("getElementSummary handles CES question with dismissed responses", async () => {
    const question = {
      id: "ces-q1",
      type: TSurveyElementTypeEnum.CES,
      headline: { default: "How easy was it?" },
      required: false,
      scale: "number",
      range: 5,
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "ces-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "ces-q1": 5 },
        finished: true,
      },
      {
        id: "response-2",
        data: {},
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "ces-q1": 2 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "ces-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CES);
    expect(entry.responseCount).toBe(1);
    expect(entry.average).toBe(3);
    expect(entry.dismissed.count).toBe(1);
  });

  test("getElementSummary handles CES question with no valid responses", async () => {
    const question = {
      id: "ces-q1",
      type: TSurveyElementTypeEnum.CES,
      headline: { default: "How easy was it?" },
      required: true,
      scale: "number",
      range: 5,
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "ces-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CES);
    expect(entry.responseCount).toBe(0);
    expect(entry.average).toBe(0);
    expect(entry.choices.every((c) => c.count === 0)).toBe(true);
  });
});

describe("scores outside the scale (ENG-3754)", () => {
  const scoreResponses = (elementId: string, scores: number[]): TSummaryResponse[] =>
    scores.map((score, i) => ({
      id: `response-${i}`,
      data: { [elementId]: score },
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      ttc: {},
      finished: true,
    }));
  const surveyOf = (element: Record<string, unknown>) =>
    ({
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [element] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    }) as unknown as TSurvey;

  test("an NPS score outside 0-10 counts in the total but adds no bucket", async () => {
    const survey = surveyOf({ id: "nps", type: TSurveyElementTypeEnum.NPS, headline: { default: "NPS" } });
    const outOfRange = Array.from({ length: 50 }, (_, i) => 11 + i);

    const summary = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      scoreResponses("nps", [10, ...outOfRange]),
      []
    );

    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.choices.map((choice) => choice.rating)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(entry.choices.every((choice) => Number.isFinite(choice.count))).toBe(true);
    expect(entry.total).toBe(51);
    expect(entry.promoters.count).toBe(51);
  });

  test("a rating outside 1-range counts in the average but adds no bucket", async () => {
    const survey = surveyOf({
      id: "rating",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "Rating" },
      range: 5,
      scale: "number",
    });

    const summary = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      scoreResponses("rating", [5, 9, 2.5]),
      []
    );

    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.choices.map((choice) => choice.rating)).toEqual([1, 2, 3, 4, 5]);
    expect(entry.choices.find((choice) => choice.rating === 5)?.count).toBe(1);
    expect(entry.responseCount).toBe(3);
    expect(entry.average).toBe(5.5);
  });
});

describe("not shown (ENG-6936)", () => {
  const ids = SURVEY_FLOW_FIXTURE_IDS;
  const survey = surveyFlowFixture;
  const elements = getElementsFromBlocks(survey.blocks);
  const dropOffOf = (dropOff: TSurveySummary["dropOff"], elementId: string) =>
    dropOff.find((entry) => entry.elementId === elementId)!;

  let sequence = 0;
  const response = (overrides: Record<string, unknown>) => {
    sequence += 1;
    return {
      id: `resp-${sequence}`,
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      finished: true,
      data: {},
      ttc: {},
      ...overrides,
    };
  };

  // Netflix only: the "Heavy users" block and the Apple TV+ follow-up were not shown.
  const netflixOnly = response({
    data: { services: ["Netflix"], fav: "Netflix" },
    ttc: { services: 1000, fav: 800 },
    notShown: surveyFlowFixtureNotShown,
  });
  const bigThree = response({
    data: { services: ["Netflix", "Disney+", "Prime Video"], hours: "12", fav: "Apple TV+" },
    ttc: { services: 1000, hours: 700, fav: 800, apple_reason: 300 },
    notShown: {},
  });
  // From before 6.2: no record, read as today.
  const legacy = response({ data: { services: ["Netflix"] }, ttc: { services: 900 }, notShown: null });

  test("each element reports how many respondents it was not shown to", () => {
    const dropOff = getSurveySummaryDropOff(survey, elements, [netflixOnly, bigThree, legacy], 3);

    expect(dropOffOf(dropOff, "hours").notShownCount).toBe(1);
    expect(dropOffOf(dropOff, "apple_reason").notShownCount).toBe(1);
    expect(dropOffOf(dropOff, "services").notShownCount).toBe(0);
  });

  test("an element not shown is neither an impression nor a drop-off, even with time left on it", () => {
    // Answered "Heavy users", then went Back, changed services and left: the stale timing on `hours`
    // must not make it the last element seen.
    const leftAfterBack = response({
      finished: false,
      data: { services: ["Netflix"] },
      ttc: { services: 1000, hours: 700 },
      notShown: { blocks: [ids.blocks.heavyUsers] },
    });

    const dropOff = getSurveySummaryDropOff(survey, elements, [leftAfterBack], 1);

    expect(dropOffOf(dropOff, "hours")).toMatchObject({ impressions: 0, dropOffCount: 0, notShownCount: 1 });
    expect(dropOffOf(dropOff, "services").dropOffCount).toBe(1);
  });

  test("a respondent who was not shown a question is outside its base, never skipped", async () => {
    // Time on `sat_netflix` without an answer reads as skipped, unless the record lists its block.
    const skipped = response({ ttc: { sat_netflix: 500 }, notShown: {} });
    const notShown = response({ ttc: { sat_netflix: 500 }, notShown: { blocks: [ids.blocks.ratings] } });
    const rated = response({ data: { sat_netflix: 5 }, ttc: { sat_netflix: 500 }, notShown: {} });
    const responses = [skipped, notShown, rated];
    const dropOff = getSurveySummaryDropOff(survey, elements, responses, 3);

    const summary = await getElementSummary(survey, elements, responses, dropOff);
    const rating = asSummaryOf(
      summary.find((entry) => "element" in entry && entry.element.id === "sat_netflix"),
      TSurveyElementTypeEnum.Rating
    );

    expect(rating.dismissed.count).toBe(1);
    expect(rating.responseCount).toBe(1);
  });

  test("changing a show-if after responses exist leaves their not-shown results unchanged", () => {
    // After both responses came in, the block's show-if is removed and another block gains one.
    const edited: TSurvey = {
      ...survey,
      blocks: survey.blocks.map((block) => {
        if (block.id === ids.blocks.heavyUsers) return { ...block, showIf: undefined };
        if (block.id === ids.blocks.concept) {
          return { ...block, showIf: { id: "showifconcept", connector: "or", conditions: [] } };
        }
        return block;
      }),
    };

    const before = getSurveySummaryDropOff(survey, elements, [netflixOnly, bigThree], 2);
    const after = getSurveySummaryDropOff(
      edited,
      getElementsFromBlocks(edited.blocks),
      [netflixOnly, bigThree],
      2
    );

    expect(after.map((entry) => entry.notShownCount)).toEqual(before.map((entry) => entry.notShownCount));
    expect(dropOffOf(after, "hours").notShownCount).toBe(1);
    expect(dropOffOf(after, "concept").notShownCount).toBe(0);
  });
});
