import {
  type TSummaryEntry,
  type TSummaryResponse,
  asSummaryOf,
  mockBaseSurvey,
} from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary, getSurveySummaryDropOff } from "./surveySummary";

describe("option bases (ENG-6937)", () => {
  const survey = surveyFlowFixture;
  const elements = getElementsFromBlocks(survey.blocks);

  let sequence = 0;
  const response = (
    data: TSummaryResponse["data"],
    notShown: TSummaryResponse["notShown"]
  ): TSummaryResponse => {
    sequence += 1;
    return {
      id: `option-base-${sequence}`,
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      finished: true,
      data,
      ttc: {},
      notShown,
    };
  };

  const summaryOf = async <TType extends TSummaryEntry["type"]>(
    responses: TSummaryResponse[],
    elementId: string,
    type: TType
  ) => {
    const dropOff = getSurveySummaryDropOff(survey, elements, responses, responses.length);
    const summary = await getElementSummary(survey, elements, responses, dropOff);
    return asSummaryOf(
      summary.find((entry) => "element" in entry && entry.element.id === elementId),
      type
    );
  };

  // "Apple TV+" in `fav` is offered only to who uses Apple TV+; "Netflix + Apple TV+" in `bundle` is Hidden.
  const netflixOnly = response(
    { fav: "Netflix", bundle: "No bundle" },
    { options: { fav: ["apple"], bundle: ["netflix_apple"] } }
  );
  const appleUser = response(
    { fav: "Apple TV+", bundle: "Netflix + Disney+" },
    { options: { bundle: ["netflix_apple"] } }
  );
  const disneyFan = response({ fav: "Disney+" }, {});
  // From before 6.2: no record, so every option counts as shown, as today.
  const legacy = response({ fav: "Netflix", bundle: "Netflix + Apple TV+" }, null);

  test("an option's percentage is over the respondents shown it, with 'shown to N' next to it", async () => {
    const fav = await summaryOf(
      [netflixOnly, appleUser, disneyFan, legacy],
      "fav",
      TSurveyElementTypeEnum.MultipleChoiceSingle
    );
    const choice = (label: string) => fav.choices.find((entry) => entry.value === label);

    expect(fav.responseCount).toBe(4);
    expect(choice("Apple TV+")).toMatchObject({ count: 1, shownCount: 3, percentage: 33.33 });
    // Shown to everyone who answered: the base is the question's, and no "shown to N".
    expect(choice("Netflix")).toEqual({ value: "Netflix", count: 2, percentage: 50 });
  });

  test("a Hidden option stays in results, marked Hidden, with the answers given before it was hidden", async () => {
    const bundle = await summaryOf(
      [netflixOnly, appleUser, legacy],
      "bundle",
      TSurveyElementTypeEnum.MultipleChoiceSingle
    );
    const hidden = bundle.choices.find((entry) => entry.value === "Netflix + Apple TV+");

    expect(hidden).toEqual({
      value: "Netflix + Apple TV+",
      count: 1,
      shownCount: 1,
      percentage: 100,
      hidden: true,
    });
  });

  test("picture choices, ranking options and matrix rows report their base too", async () => {
    const responses: TSummaryResponse[] = [
      response(
        { ad_pick: ["poster_a"], brand_rank: ["Netflix", "Disney+"], brand_grid: { Netflix: "Good" } },
        {
          options: { ad_pick: ["poster_b"], brand_rank: ["prime"] },
          rows: { brand_grid: ["row_disney"] },
        }
      ),
      response(
        {
          ad_pick: ["poster_b"],
          brand_rank: ["Prime Video", "Netflix"],
          brand_grid: { Netflix: "Poor", "Disney+": "Good" },
        },
        {}
      ),
    ];

    const picture = await summaryOf(responses, "ad_pick", TSurveyElementTypeEnum.PictureSelection);
    expect(picture.choices.find((entry) => entry.id === "poster_b")).toMatchObject({
      count: 1,
      shownCount: 1,
      percentage: 100,
    });

    const ranking = await summaryOf(responses, "brand_rank", TSurveyElementTypeEnum.Ranking);
    expect(ranking.choices.find((entry) => entry.value === "Prime Video")).toMatchObject({
      count: 1,
      shownCount: 1,
    });

    const matrix = await summaryOf(responses, "brand_grid", TSurveyElementTypeEnum.Matrix);
    expect(matrix.data.find((row) => row.rowLabel === "Disney+")).toMatchObject({
      totalResponsesForRow: 1,
      shownCount: 1,
    });
    expect(matrix.data.find((row) => row.rowLabel === "Netflix")).not.toHaveProperty("shownCount");
  });

  test("a stored pick of an option the respondent wasn't shown is left out, as the export blanks it (P51)", async () => {
    // The record says Apple TV+ was not shown, yet the stored answer still names it.
    const stalePick = response({ fav: "Apple TV+" }, { options: { fav: ["apple"] } });
    const fav = await summaryOf([stalePick, appleUser], "fav", TSurveyElementTypeEnum.MultipleChoiceSingle);
    const apple = fav.choices.find((entry) => entry.value === "Apple TV+");

    expect(apple?.count).toBe(1);
    expect(apple?.percentage).toBeLessThanOrEqual(100);

    const picture = await summaryOf(
      [response({ ad_pick: ["poster_b"] }, { options: { ad_pick: ["poster_b"] } })],
      "ad_pick",
      TSurveyElementTypeEnum.PictureSelection
    );
    expect(picture.choices.find((entry) => entry.id === "poster_b")?.count).toBe(0);

    const matrix = await summaryOf(
      [response({ brand_grid: { "Disney+": "Good" } }, { rows: { brand_grid: ["row_disney"] } })],
      "brand_grid",
      TSurveyElementTypeEnum.Matrix
    );
    expect(matrix.data.find((row) => row.rowLabel === "Disney+")?.totalResponsesForRow).toBe(0);
  });

  // ENG-6991: an element stored with a prototype-member id, from before such ids were refused. A
  // record without that id used to read `Object.prototype.constructor` and throw for every viewer.
  test.each(["constructor", "toString"])(
    "an element with id `%s` still summarises when the record does not list it",
    async (legacyId) => {
      const legacySurvey = {
        ...survey,
        blocks: survey.blocks.map((block) => ({
          ...block,
          elements: block.elements.map((el) => (el.id === "fav" ? { ...el, id: legacyId } : el)),
        })),
      };
      const legacyElements = getElementsFromBlocks(legacySurvey.blocks);
      const responses = [response({ [legacyId]: "Netflix" }, { options: { bundle: ["netflix_apple"] } })];
      const dropOff = getSurveySummaryDropOff(legacySurvey, legacyElements, responses, responses.length);
      const summary = await getElementSummary(legacySurvey, legacyElements, responses, dropOff);
      const fav = asSummaryOf(
        summary.find((entry) => "element" in entry && entry.element.id === legacyId),
        TSurveyElementTypeEnum.MultipleChoiceSingle
      );

      expect(fav.choices.find((entry) => entry.value === "Netflix")).toEqual({
        value: "Netflix",
        count: 1,
        percentage: 100,
      });
    }
  );
});

describe("earlier texts and unmapped values (ADR 0069)", () => {
  const fruitChoices = [
    {
      id: "c1",
      label: { default: "Apple", de: "Apfel", fr: "Pomme" },
      earlierLabels: { default: ["Pear"] },
    },
    { id: "c2", label: { default: "Banana", de: "Banane", fr: "Banane" } },
  ];

  const surveyWith = (element: Record<string, unknown>) =>
    ({
      ...mockBaseSurvey,
      blocks: [{ id: "block1", name: "Block 1", elements: [element] }],
      languages: [
        { language: { code: "en" }, default: true },
        { language: { code: "de" }, default: false },
        { language: { code: "fr" }, default: false },
      ],
    }) as unknown as TSurvey;

  const answers = (elementId: string, ...given: [unknown, string | null][]): TSummaryResponse[] =>
    given.map(([value, language], index) => ({
      id: `response-${index}`,
      data: { [elementId]: value } as TSummaryResponse["data"],
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language,
      ttc: {},
      finished: true,
    }));

  const summarize = async (survey: TSurvey, responses: TSummaryResponse[]) =>
    (await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, []))[0];

  test("counts an answer given before a rename, or in another language, on its option; the rest are unmapped", async () => {
    const survey = surveyWith({
      id: "fruit",
      type: TSurveyElementTypeEnum.MultipleChoiceSingle,
      headline: { default: "Fruit?" },
      required: true,
      choices: fruitChoices,
    });

    const entry = asSummaryOf(
      await summarize(
        survey,
        answers("fruit", ["Pear", null], ["Pomme", "de"], ["Banana", null], ["Kiwi", null])
      ),
      TSurveyElementTypeEnum.MultipleChoiceSingle
    );

    expect(entry.choices.map(({ value, count, percentage }) => ({ value, count, percentage }))).toEqual([
      { value: "Apple", count: 2, percentage: 50 },
      { value: "Banana", count: 1, percentage: 25 },
    ]);
    expect(entry.responseCount).toBe(4);
    expect(entry.unmappedCount).toBe(1);
  });

  test("an unmatched answer on a question with an Other option is an Other answer, not an unmapped one", async () => {
    const survey = surveyWith({
      id: "fruit",
      type: TSurveyElementTypeEnum.MultipleChoiceMulti,
      headline: { default: "Fruit?" },
      required: true,
      choices: [...fruitChoices, { id: "other", label: { default: "Other" } }],
    });

    const entry = asSummaryOf(
      await summarize(survey, answers("fruit", [["Pear", "Kiwi"], null])),
      TSurveyElementTypeEnum.MultipleChoiceMulti
    );

    expect(entry.choices.map(({ value, count }) => ({ value, count }))).toEqual([
      { value: "Apple", count: 1 },
      { value: "Banana", count: 0 },
      { value: "Other", count: 1 },
    ]);
    expect(entry.unmappedCount).toBeUndefined();
  });

  test("ranks an option by its earlier text and counts an unmatched entry as unmapped", async () => {
    const survey = surveyWith({
      id: "rank",
      type: TSurveyElementTypeEnum.Ranking,
      headline: { default: "Rank" },
      required: true,
      choices: fruitChoices,
    });

    const entry = asSummaryOf(
      await summarize(survey, answers("rank", [["Pear", "Kiwi", "Banane"], "fr"])),
      TSurveyElementTypeEnum.Ranking
    );

    expect(entry.choices.map(({ value, count, avgRanking }) => ({ value, count, avgRanking }))).toEqual([
      { value: "Apple", count: 1, avgRanking: 1 },
      { value: "Banana", count: 1, avgRanking: 3 },
    ]);
    expect(entry.unmappedCount).toBe(1);
  });

  test("reads matrix rows and columns by their earlier texts and counts each unmatched cell", async () => {
    const survey = surveyWith({
      id: "grid",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate" },
      required: true,
      rows: [
        { id: "r1", label: { default: "Price" }, earlierLabels: { default: ["Cost"] } },
        { id: "r2", label: { default: "Speed" } },
      ],
      columns: [
        { id: "k1", label: { default: "Fair" }, earlierLabels: { default: ["OK"] } },
        { id: "k2", label: { default: "Good" } },
      ],
    });

    const entry = asSummaryOf(
      await summarize(survey, answers("grid", [{ Cost: "OK", Speed: "Meh", Extra: "Good" }, null])),
      TSurveyElementTypeEnum.Matrix
    );

    expect(
      entry.data.map(({ rowLabel, totalResponsesForRow }) => ({ rowLabel, totalResponsesForRow }))
    ).toEqual([
      { rowLabel: "Price", totalResponsesForRow: 1 },
      { rowLabel: "Speed", totalResponsesForRow: 0 },
    ]);
    expect(entry.data[0].columnPercentages).toEqual([
      { column: "Fair", percentage: 100 },
      { column: "Good", percentage: 0 },
    ]);
    expect(entry.unmappedCount).toBe(2);
  });

  test("counts a matrix cell once, for the row its key names in the response language", async () => {
    const survey = surveyWith({
      id: "grid",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate" },
      required: true,
      rows: [
        { id: "r1", label: { default: "A", de: "B" } },
        { id: "r2", label: { default: "B", de: "A" } },
      ],
      columns: [{ id: "k1", label: { default: "Good", de: "Gut" } }],
    });

    const entry = asSummaryOf(
      await summarize(survey, answers("grid", [{ B: "Good" }, null])),
      TSurveyElementTypeEnum.Matrix
    );

    expect(
      entry.data.map(({ rowLabel, totalResponsesForRow }) => ({ rowLabel, totalResponsesForRow }))
    ).toEqual([
      { rowLabel: "A", totalResponsesForRow: 0 },
      { rowLabel: "B", totalResponsesForRow: 1 },
    ]);
  });
});
