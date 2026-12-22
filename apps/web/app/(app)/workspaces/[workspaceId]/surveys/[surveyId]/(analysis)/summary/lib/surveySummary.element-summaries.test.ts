import { type TSummaryResponse, asSummaryOf, mockBaseSurvey } from "./__mocks__/surveySummary-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  TSurvey,
  TSurveyElementSummaryMultipleChoice,
  TSurveyElementSummaryRanking,
  TSurveySummary,
} from "@formbricks/types/surveys/types";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";
// Ensure this path is correct
import { convertFloatTo2Decimal } from "./utils";

describe("getQuestionSummary", () => {
  const survey: TSurvey = {
    ...mockBaseSurvey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "q_open",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Open Text" },
            required: false,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q_multi_single",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Multi Single" },
            required: false,
            choices: [
              { id: "c1", label: { default: "Choice 1" } },
              { id: "c2", label: { default: "Choice 2" } },
            ],
            shuffleOption: "none",
          },
        ],
      },
    ],
    questions: [],
    hiddenFields: { enabled: true, fieldIds: ["hidden1"] },
    // The rows are what the accessors read since ENG-2412; a real survey read carries both.
    embeddedFields: embeddedFieldsFromLegacyInput({ hiddenFields: { enabled: true, fieldIds: ["hidden1"] } }),
  };
  const responses: TSummaryResponse[] = [
    {
      id: "r1",
      data: { q_open: "Open answer", q_multi_single: "Choice 1", hidden1: "Hidden val" },
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    },
  ];
  const mockDropOff: TSurveySummary["dropOff"] = []; // Simplified for this test

  beforeEach(() => {
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
    // React cache is already mocked globally - no need to mock it again
  });

  test("summarizes OpenText questions", async () => {
    const summary = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      mockDropOff
    );
    const openTextSummary = summary.find((s) => "element" in s && s.element.id === "q_open");
    expect(openTextSummary?.type).toBe(TSurveyElementTypeEnum.OpenText);
    expect(openTextSummary?.responseCount).toBe(1);
    // @ts-expect-error -- the summary is a union; the fixture, not the type, fixes which member it is
    expect(openTextSummary?.samples[0].value).toBe("Open answer");
  });

  test("summarizes MultipleChoiceSingle questions", async () => {
    const summary = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      mockDropOff
    );
    const multiSingleSummary = summary.find((s) => "element" in s && s.element.id === "q_multi_single");
    expect(multiSingleSummary?.type).toBe(TSurveyElementTypeEnum.MultipleChoiceSingle);
    expect(multiSingleSummary?.responseCount).toBe(1);
    // @ts-expect-error -- the summary is a union; the fixture, not the type, fixes which member it is
    expect(multiSingleSummary?.choices[0].value).toBe("Choice 1");
    // @ts-expect-error -- the summary is a union; the fixture, not the type, fixes which member it is
    expect(multiSingleSummary?.choices[0].count).toBe(1);
    // @ts-expect-error -- the summary is a union; the fixture, not the type, fixes which member it is
    expect(multiSingleSummary?.choices[0].percentage).toBe(100);
  });

  test("summarizes MultipleChoiceSingle questions with noneOption", async () => {
    const surveyWithNone = {
      ...mockBaseSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q_multi_none",
              type: TSurveyElementTypeEnum.MultipleChoiceSingle,
              headline: { default: "Pick one or none" },
              required: false,
              choices: [
                { id: "c1", label: { default: "Choice 1" } },
                { id: "c2", label: { default: "Choice 2" } },
                { id: "none", label: { default: "None of the above" } }, // none option with id "none"
              ],
              shuffleOption: "none",
            },
          ],
        },
      ],
      questions: [],
    };

    const responsesWithNone = [
      {
        id: "r1",
        data: { q_multi_none: "Choice 1" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "default",
        ttc: {},
        finished: true,
      },
      {
        id: "r2",
        data: { q_multi_none: "None of the above" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "default",
        ttc: {},
        finished: true,
      },
      {
        id: "r3",
        data: { q_multi_none: "None of the above" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "default",
        ttc: {},
        finished: true,
      },
    ];

    const summary = await getElementSummary(
      surveyWithNone as unknown as TSurvey,
      getElementsFromBlocks((surveyWithNone as unknown as TSurvey).blocks),
      responsesWithNone,
      []
    );

    const multiNoneSummary = summary.find((s) => "element" in s && s.element.id === "q_multi_none");
    expect(multiNoneSummary?.type).toBe(TSurveyElementTypeEnum.MultipleChoiceSingle);
    expect(multiNoneSummary?.responseCount).toBe(3);

    // Check that "None of the above" option is included in choices
    // The summary is a union; the fixture, not the type, fixes which member it is.
    const noneChoice = (multiNoneSummary as TSurveyElementSummaryMultipleChoice | undefined)?.choices.find(
      (c) => c.value === "None of the above"
    );
    expect(noneChoice).toBeDefined();
    expect(noneChoice?.count).toBe(2);
    expect(noneChoice?.percentage).toBeCloseTo(66.67, 1);
  });

  test("summarizes HiddenFields", async () => {
    const summary = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      mockDropOff
    );
    const hiddenFieldSummary = summary.find((s) => s.type === "hiddenField" && s.id === "hidden1");
    expect(hiddenFieldSummary).toBeDefined();
    expect(hiddenFieldSummary?.responseCount).toBe(1);
    // @ts-expect-error -- the summary is a union; the fixture, not the type, fixes which member it is
    expect(hiddenFieldSummary?.samples[0].value).toBe("Hidden val");
  });

  /**
   * ENG-3233. The card is titled by `label`; `id` stays the storage key the samples were read from,
   * because that is what addresses `response.data`. Red on main, where there was no `label` and the
   * card showed `utm_campaign`.
   */
  test("titles a hidden-field summary by the field's name, keeping the storage key on id", async () => {
    const renamedSurvey = {
      ...survey,
      embeddedFields: [
        {
          field: {
            name: "Campaign",
            key: null,
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "utm_campaign" },
        },
      ],
    };
    const renamedResponses = [
      { ...responses[0], data: { utm_campaign: "spring_sale" } },
    ] as unknown as typeof responses;

    const summary = await getElementSummary(
      renamedSurvey as unknown as TSurvey,
      getElementsFromBlocks((renamedSurvey as unknown as TSurvey).blocks),
      renamedResponses,
      mockDropOff
    );

    const hiddenFieldSummary = summary.find((s) => s.type === "hiddenField");
    // `samples` as well as the metadata: the point of the rename is that the *label* changed while
    // the key the value is read by did not, so an implementation that looked values up by label
    // would still produce this id and label — with an empty sample list.
    expect(hiddenFieldSummary).toMatchObject({
      id: "utm_campaign",
      label: "Campaign",
      samples: [expect.objectContaining({ value: "spring_sale" })],
    });
  });

  describe("Ranking question type tests", () => {
    test("getQuestionSummary correctly processes ranking question with default language responses", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
          { id: "item3", label: { default: "Item 3" } },
        ],
      };

      const survey = {
        id: "survey-1",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [question],
          },
        ],
        questions: [],
        languages: [],
        welcomeCard: { enabled: false },
      } as unknown as TSurvey;

      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": ["Item 1", "Item 2", "Item 3"] },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
        {
          id: "response-2",
          data: { "ranking-q1": ["Item 2", "Item 1", "Item 3"] },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(2);
      expect(entry.choices).toHaveLength(3);

      // Item 1 is in position 1 once and position 2 once, so avg ranking should be (1+2)/2 = 1.5
      const item1 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 1"
      );
      expect(item1?.count).toBe(2);
      expect(item1?.avgRanking).toBe(1.5);

      // Item 2 is in position 1 once and position 2 once, so avg ranking should be (1+2)/2 = 1.5
      const item2 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 2"
      );
      expect(item2?.count).toBe(2);
      expect(item2?.avgRanking).toBe(1.5);

      // Item 3 is in position 3 twice, so avg ranking should be 3
      const item3 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 3"
      );
      expect(item3?.count).toBe(2);
      expect(item3?.avgRanking).toBe(3);
    });

    test("getQuestionSummary aggregates a ranked Other with its average rank and typed values", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
          { id: "other", label: { default: "Other" } },
        ],
      };

      const survey = {
        id: "survey-1",
        blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
        questions: [],
        languages: [],
        welcomeCard: { enabled: false },
      } as unknown as TSurvey;

      const buildResponse = (id: string, answer: string[]) => ({
        id,
        data: { "ranking-q1": answer },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      });

      const responses: TSummaryResponse[] = [
        buildResponse("response-1", ["Integrations", "Item 1", "Item 2"]),
        buildResponse("response-2", ["Item 2", "Item 1", "Self-hosting"]),
        buildResponse("response-3", ["Item 1", "Item 2"]),
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      const choices = (summary[0] as TSurveyElementSummaryRanking).choices;
      expect(choices.map((c) => c.value)).toEqual(["Item 1", "Item 2", "Other"]);

      const other = choices[2];
      // Ranked 1st once and 3rd once
      expect(other.count).toBe(2);
      expect(other.avgRanking).toBe(2);
      expect(other.others?.map((o) => o.value)).toEqual(["Integrations", "Self-hosting"]);

      // The typed text never counts toward a regular choice
      expect(choices[0]).toMatchObject({ value: "Item 1", count: 3 });
    });

    test.each([
      {
        name: "counts an Other ranked with no text but lists no value, falling back to the Other label",
        otherLabel: "",
        answer: ["", "Item 1"],
        expected: { value: "Other", count: 1, avgRanking: 1, others: [] },
      },
      {
        name: "reports an unranked Other with a zero count and average",
        otherLabel: "Something else",
        answer: ["Item 1"],
        expected: { value: "Something else", count: 0, avgRanking: 0, others: [] },
      },
    ])("getQuestionSummary $name", async ({ otherLabel, answer, expected }) => {
      const survey = {
        id: "survey-1",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "ranking-q1",
                type: TSurveyElementTypeEnum.Ranking,
                headline: { default: "Rank these items" },
                required: true,
                choices: [
                  { id: "item1", label: { default: "Item 1" } },
                  { id: "other", label: { default: otherLabel } },
                ],
              },
            ],
          },
        ],
        questions: [],
        languages: [],
        welcomeCard: { enabled: false },
      } as unknown as TSurvey;

      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": answer },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"]);

      const other = (summary[0] as TSurveyElementSummaryRanking).choices.at(-1);
      expect(other).toEqual(expected);
    });

    test("getQuestionSummary ignores unmatched ranking entries when there is no Other option", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
        ],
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
          data: { "ranking-q1": ["Renamed item", "Item 1"] },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"]);

      const choices = (summary[0] as TSurveyElementSummaryRanking).choices;
      expect(choices.map((c) => c.value)).toEqual(["Item 1", "Item 2"]);
      expect(choices[0].avgRanking).toBe(2);
    });
  });
});
