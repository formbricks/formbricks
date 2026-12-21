import { createInMemoryResponseFindMany } from "@/lib/response/__mocks__/response-find-many.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseFilterCriteria } from "@formbricks/types/responses";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
  surveyFlowFixtureNotShown,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import {
  TSurvey,
  TSurveyElementSummaryMultipleChoice,
  TSurveyElementSummaryRanking,
  TSurveyElementSummarySignature,
  TSurveySummary,
} from "@formbricks/types/surveys/types";
import { TLanguage } from "@formbricks/types/workspace";
import { getQuotasSummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { getDisplayCountBySurveyId } from "@/lib/display/service";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import {
  getElementSummary,
  getResponsesForSummary,
  getSurveySummary,
  getSurveySummaryDropOff,
  getSurveySummaryMeta,
} from "./surveySummary";
// Ensure this path is correct
import { convertFloatTo2Decimal } from "./utils";

type TSummaryEntry = TSurveySummary["summary"][number];
type TSummaryResponse = Parameters<typeof getElementSummary>[2][number];

/** Response rows holding values `TResponseData` does not allow, for tests of how the summary copes. */
const malformedResponses = (responses: unknown[]) => responses as TSummaryResponse[];

/** The summary entries whose `type` can be `TType` (a multiple-choice entry covers two types). */
type TSummaryOf<TType, TEntry = TSummaryEntry> = TEntry extends { type: infer TEntryType }
  ? TType extends TEntryType
    ? TEntry
    : never
  : never;

/** Checks the summary entry's type and narrows it to that type, so a test can read its fields. */
const asSummaryOf = <TType extends TSummaryEntry["type"]>(entry: TSummaryEntry | undefined, type: TType) => {
  expect(entry?.type).toBe(type);
  return entry as TSummaryOf<TType>;
};

vi.mock("@/lib/display/service", () => ({
  getDisplayCountBySurveyId: vi.fn(),
}));
vi.mock("@/lib/i18n/utils", () => ({
  getLocalizedValue: vi.fn((value: Record<string, string> | undefined, lang: string) => {
    // Handle the case when value is undefined or null
    if (!value) return "";
    return value[lang] || value.default || "";
  }),
}));
vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectoryId: vi.fn(() => Promise.resolve("directory-1")),
}));
vi.mock("@/lib/response/where-clause", () => ({
  buildWhereClause: vi.fn(() => ({})),
}));
vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));
vi.mock("@/lib/surveyLogic/utils", () => ({
  evaluateLogic: vi.fn(),
  performActions: vi.fn(() => ({ jumpTarget: undefined, requiredElementIds: [], calculations: {} })),
}));
vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    response: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey", () => ({
  getQuotasSummary: vi.fn(),
}));

vi.mock("./utils", () => ({
  convertFloatTo2Decimal: vi.fn((num: number | null | undefined) =>
    num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
  ),
}));

const mockSurveyId = "survey_123";

const mockBaseSurvey: TSurvey = {
  id: mockSurveyId,
  name: "Test Survey",
  blocks: [],
  questions: [],
  welcomeCard: { enabled: false, headline: { default: "Welcome" } } as unknown as TSurvey["welcomeCard"],
  endings: [],
  hiddenFields: { enabled: false, fieldIds: [] },
  languages: [
    { language: { id: "lang1", code: "en" } as unknown as TLanguage, default: true, enabled: true },
  ],
  variables: [],
  autoClose: null,
  triggers: [],
  status: "inProgress",
  type: "app",
  styling: {},
  segment: null,
  recontactDays: null,
  autoComplete: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  displayOption: "displayOnce",
  displayPercentage: null,
  singleUse: null,
  surveyClosedMessage: null,
  pin: null,
  createdBy: "user_123",
  isVerifyEmailEnabled: false,
  workspaceOverwrites: null,
  showLanguageSwitch: false,
  isBackButtonHidden: false,
  followUps: [],
  recaptcha: { enabled: false, threshold: 0.5 },
} as unknown as TSurvey;

const mockResponses: TSummaryResponse[] = [
  {
    id: "res1",
    data: { q1: "Answer 1" },
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 100, _total: 100 },
    finished: true,
  },
  {
    id: "res2",
    data: { q1: "Answer 2" },
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 150, _total: 150 },
    finished: true,
  },
  {
    id: "res3",
    data: {},
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 30, _total: 30 },
    finished: false,
  },
];

const mockQuotas = [
  {
    id: "quota1",
    name: "Quota 1",
    limit: 10,
    count: 5,
    percentage: 50,
  },
  {
    id: "quota2",
    name: "Quota 2",
    limit: 20,
    count: 10,
    percentage: 50,
  },
];

describe("getSurveySummaryMeta", () => {
  beforeEach(() => {
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
  });

  test("calculates meta correctly", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, mockResponses, 10, mockQuotas);
    expect(meta.displayCount).toBe(10);
    expect(meta.totalResponses).toBe(3);
    expect(meta.startsPercentage).toBe(30);
    expect(meta.completedResponses).toBe(2);
    expect(meta.completedPercentage).toBe(20);
    expect(meta.dropOffCount).toBe(1);
    expect(meta.dropOffPercentage).toBe(33.33); // (1/3)*100
    expect(meta.ttcAverage).toBe(125); // (100+150)/2
    expect(meta.quotasCompleted).toBe(0);
    expect(meta.quotasCompletedPercentage).toBe(0);
  });

  test("returns no completion time when only partial responses have timing", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, [mockResponses[2]], 1, mockQuotas);
    expect(meta.ttcAverage).toBe(0);
  });

  test("handles zero display count", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, mockResponses, 0, mockQuotas);
    expect(meta.startsPercentage).toBe(0);
    expect(meta.completedPercentage).toBe(0);
  });

  test("handles zero responses", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, [], 10, mockQuotas);
    expect(meta.totalResponses).toBe(0);
    expect(meta.completedResponses).toBe(0);
    expect(meta.dropOffCount).toBe(0);
    expect(meta.dropOffPercentage).toBe(0);
    expect(meta.ttcAverage).toBe(0);
  });

  test("uses block-level TTC once per block and skips completions without timing", () => {
    const surveyWithOneBlockThreeElements: TSurvey = {
      ...mockBaseSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q1" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
            {
              id: "q2",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q2" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
            {
              id: "q3",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q3" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
      ],
      questions: [],
    };

    const responses: TSummaryResponse[] = [
      {
        ...mockResponses[0],
        data: { q1: "a", q2: "b", q3: "c" },
        ttc: { q1: 5000, q2: 5000, q3: 4800, _total: 14800 },
      },
      { ...mockResponses[1], ttc: {} },
    ];

    const meta = getSurveySummaryMeta(surveyWithOneBlockThreeElements, responses, 2, mockQuotas);
    expect(meta.ttcAverage).toBe(5000);
  });
});

describe("getSurveySummaryDropOff", () => {
  const surveyWithBlocks: TSurvey = {
    ...mockBaseSurvey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Q1" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q2",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Q2" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ],
      },
    ],
    questions: [],
  };

  beforeEach(() => {
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
  });

  test("calculates dropOff correctly with welcome card disabled", () => {
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { q1: "a" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 5 }, // Saw q2 but didn't answer it
        finished: false,
      }, // Dropped at q2
      {
        id: "r2",
        data: { q1: "b", q2: "c" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 10 },
        finished: true,
      }, // Completed
    ];
    const displayCount = 5; // 5 displays
    const dropOff = getSurveySummaryDropOff(
      surveyWithBlocks,
      getElementsFromBlocks(surveyWithBlocks.blocks),
      responses,
      displayCount
    );

    expect(dropOff).toHaveLength(2);
    // Q1: welcome card disabled so impressions = displayCount
    expect(dropOff[0].elementId).toBe("q1");
    expect(dropOff[0].impressions).toBe(displayCount);
    expect(dropOff[0].dropOffCount).toBe(displayCount - responses.length); // 5 displays - 2 started = 3 dropped before q1
    expect(dropOff[0].dropOffPercentage).toBe(60); // (3/5)*100
    expect(dropOff[0].ttc).toBe(10);

    // Q2: both responses saw q2 (r1 has ttc for q2, r2 answered q2)
    expect(dropOff[1].elementId).toBe("q2");
    expect(dropOff[1].impressions).toBe(2);
    expect(dropOff[1].dropOffCount).toBe(1); // r1 dropped at q2 (last seen element)
    expect(dropOff[1].dropOffPercentage).toBe(50); // (1/2)*100
    expect(dropOff[1].ttc).toBe(10); // block-level TTC uses max block time per response
  });

  test("drop-off attributed to last seen element when user doesn't reach next question", () => {
    // Welcome card enabled so first element drop-off is NOT overridden by displayCount
    const surveyWithWelcome: TSurvey = {
      ...surveyWithBlocks,
      welcomeCard: { enabled: true, headline: { default: "Welcome" } } as unknown as TSurvey["welcomeCard"],
    };
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { q1: "a" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10 }, // Only saw q1, never reached q2
        finished: false,
      },
    ];
    const displayCount = 1;
    const dropOff = getSurveySummaryDropOff(
      surveyWithWelcome,
      getElementsFromBlocks(surveyWithWelcome.blocks),
      responses,
      displayCount
    );

    expect(dropOff[0].impressions).toBe(1); // Saw q1
    expect(dropOff[0].dropOffCount).toBe(1); // Dropped at q1 (last seen element)
    expect(dropOff[1].impressions).toBe(0); // Never saw q2
    expect(dropOff[1].dropOffCount).toBe(0);
  });

  test("handles logic jumps — impressions based on actual ttc/data, not logic replay", () => {
    // Survey with 4 questions across 4 blocks, logic on block2 jumps q2->q4 (skipping q3)
    const surveyWithLogic: TSurvey = {
      ...mockBaseSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q1" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block2",
          name: "Block 2",
          elements: [
            {
              id: "q2",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q2" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block3",
          name: "Block 3",
          elements: [
            {
              id: "q3",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q3" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block4",
          name: "Block 4",
          elements: [
            {
              id: "q4",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q4" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
      ],
      questions: [],
    };

    // Response where user answered q1, q2, then logic jumped to q4 (skipping q3).
    // The ttc/data reflects exactly what elements were shown — no logic replay needed.
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { q1: "a", q2: "b", q4: "d" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 10, q4: 10 }, // q3 has no ttc entry — was skipped by logic
        finished: false,
      },
    ];

    const dropOff = getSurveySummaryDropOff(
      surveyWithLogic,
      getElementsFromBlocks(surveyWithLogic.blocks),
      responses,
      1
    );

    expect(dropOff[0].impressions).toBe(1); // q1: seen
    expect(dropOff[1].impressions).toBe(1); // q2: seen
    expect(dropOff[2].impressions).toBe(0); // q3: skipped by logic (no ttc, no data)
    expect(dropOff[3].impressions).toBe(1); // q4: jumped to, seen
    expect(dropOff[3].dropOffCount).toBe(1); // Dropped at q4 (last seen element, not finished)
  });
});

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

    test("getQuestionSummary correctly processes ranking question with non-default language responses", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items", es: "Clasifica estos elementos" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1", es: "Elemento 1" } },
          { id: "item2", label: { default: "Item 2", es: "Elemento 2" } },
          { id: "item3", label: { default: "Item 3", es: "Elemento 3" } },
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
        languages: [{ language: { code: "es" }, default: false }],
        welcomeCard: { enabled: false },
      } as unknown as TSurvey;

      // Spanish response with Spanish labels
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": ["Elemento 2", "Elemento 1", "Elemento 3"] },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: "es",
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(1);

      // Item 1 is in position 2, so avg ranking should be 2
      const item1 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 1"
      );
      expect(item1?.count).toBe(1);
      expect(item1?.avgRanking).toBe(2);

      // Item 2 is in position 1, so avg ranking should be 1
      const item2 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 2"
      );
      expect(item2?.count).toBe(1);
      expect(item2?.avgRanking).toBe(1);

      // Item 3 is in position 3, so avg ranking should be 3
      const item3 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 3"
      );
      expect(item3?.count).toBe(1);
      expect(item3?.avgRanking).toBe(3);
    });

    test("getQuestionSummary handles ranking question with no ranking data in responses", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: false,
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

      // Responses without any ranking data
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: {}, // No ranking data
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
        {
          id: "response-2",
          data: { "other-q": "some value" }, // No ranking data
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 2, dropOffCount: 2, dropOffPercentage: 100 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(0);
      expect(entry.choices).toHaveLength(3);

      // All items should have count 0 and avgRanking 0
      entry.choices.forEach(
        (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
          expect(choice.count).toBe(0);
          expect(choice.avgRanking).toBe(0);
        }
      );
    });

    test("getQuestionSummary handles ranking question with non-array answers", async () => {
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

      // Responses with invalid ranking data (not an array)
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": "Item 1" }, // Not an array
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(0); // No valid responses
      expect(entry.choices).toHaveLength(3);

      // All items should have count 0 and avgRanking 0 since we had no valid ranking data
      entry.choices.forEach(
        (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
          expect(choice.count).toBe(0);
          expect(choice.avgRanking).toBe(0);
        }
      );
    });

    test("getQuestionSummary handles ranking question with values not in choices", async () => {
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

      // Response with some values not in choices
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": ["Item 1", "Unknown Item", "Item 3"] }, // "Unknown Item" is not in choices
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(1);
      expect(entry.choices).toHaveLength(3);

      // Item 1 is in position 1, so avg ranking should be 1
      const item1 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 1"
      );
      expect(item1?.count).toBe(1);
      expect(item1?.avgRanking).toBe(1);

      // Item 2 was not ranked, so should have count 0 and avgRanking 0
      const item2 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 2"
      );
      expect(item2?.count).toBe(0);
      expect(item2?.avgRanking).toBe(0);

      // Item 3 is in position 3, so avg ranking should be 3
      const item3 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 3"
      );
      expect(item3?.count).toBe(1);
      expect(item3?.avgRanking).toBe(3);
    });
  });
});

describe("getSurveySummary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Default mocks for services
    vi.mocked(getSurvey).mockResolvedValue(mockBaseSurvey);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(mockResponses.length);
    vi.mocked(getQuotasSummary).mockResolvedValue(mockQuotas);
    // For getResponsesForSummary mock, we need to ensure it's correctly used by getSurveySummary
    // Since getSurveySummary calls getResponsesForSummary internally, we'll mock prisma.response.findMany
    // which is used by the actual implementation of getResponsesForSummary.
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(
      mockResponses.map((r) => ({
        ...r,
        contactId: null,
        personAttributes: {},
      }))
    );
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(10);

    // Mock internal function calls if they are complex, otherwise let them run with mocked data
    // For simplicity, we can assume getSurveySummaryDropOff and getQuestionSummary are tested independently
    // and will work correctly if their inputs (survey, responses, displayCount) are correct.
    // Or, provide simplified mocks for them if needed.
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
    // React cache is already mocked globally - no need to mock it again
  });

  test("returns survey summary successfully", async () => {
    const summary = await getSurveySummary(mockSurveyId);
    expect(summary.meta.totalResponses).toBe(mockResponses.length);
    expect(summary.meta.displayCount).toBe(10);
    expect(summary.dropOff).toBeDefined();
    expect(summary.summary).toBeDefined();
    expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    expect(prisma.response.findMany).toHaveBeenCalled(); // Check if getResponsesForSummary was effectively called
    expect(getDisplayCountBySurveyId).toHaveBeenCalled();
  });

  // A draft or migrated block can be stored without `elements` (ENG-2497).
  test("summarizes a survey that has a block with no elements array", async () => {
    const openText = {
      id: "q1",
      type: TSurveyElementTypeEnum.OpenText,
      headline: { default: "Tell us more" },
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    } as unknown as TSurveyElement;
    vi.mocked(getSurvey).mockResolvedValue({
      ...mockBaseSurvey,
      blocks: [
        { id: "legacy", name: "Legacy block" },
        { id: "blk", name: "Block", elements: [openText] },
      ] as unknown as TSurvey["blocks"],
    });

    const summary = await getSurveySummary(mockSurveyId);

    expect(summary.dropOff.map((entry) => entry.elementId)).toEqual(["q1"]);
    expect(summary.summary).toHaveLength(1);
    expect(summary.summary[0]).toMatchObject({ element: { id: "q1" } });
  });

  test("throws ResourceNotFoundError if survey not found", async () => {
    vi.mocked(getSurvey).mockResolvedValue(null);
    await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(ResourceNotFoundError);
  });

  test("handles filterCriteria", async () => {
    const filterCriteria: TResponseFilterCriteria = { finished: true };
    const finishedResponses = mockResponses
      .filter((r) => r.finished)
      .map((r) => ({ ...r, contactId: null, personAttributes: {} }));
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(finishedResponses);

    await getSurveySummary(mockSurveyId, filterCriteria);

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ surveyId: mockSurveyId }), // buildWhereClause is mocked
      })
    );
    expect(getDisplayCountBySurveyId).toHaveBeenCalledWith(
      mockSurveyId,
      expect.objectContaining({ responseIds: expect.any(Array) })
    );
  });

  test("does not pass responseIds for date-only filterCriteria", async () => {
    const filterCriteria: TResponseFilterCriteria = {
      createdAt: {
        min: new Date("2024-01-01T00:00:00.000Z"),
        max: new Date("2024-01-31T23:59:59.999Z"),
      },
    };

    await getSurveySummary(mockSurveyId, filterCriteria);

    expect(getDisplayCountBySurveyId).toHaveBeenCalledWith(mockSurveyId, {
      createdAt: filterCriteria.createdAt,
    });
  });
});

describe("getResponsesForSummary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSurvey).mockResolvedValue(mockBaseSurvey);
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(
      mockResponses.map((r) => ({
        ...r,
        contactId: null,
        personAttributes: {},
      }))
    );
    // React cache is already mocked globally - no need to mock it again
  });

  test("fetches and transforms responses", async () => {
    const limit = 2;
    const result = await getResponsesForSummary(mockSurveyId, limit);

    expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: limit,
        where: { surveyId: mockSurveyId }, // buildWhereClause is mocked to return {}
      })
    );
    expect(result).toHaveLength(mockResponses.length); // Mock returns all, actual would be limited by prisma
    expect(result[0].id).toBe(mockResponses[0].id);
    expect(result[0].contact).toBeNull(); // As per transformation logic
  });

  test("returns empty array if survey not found", async () => {
    vi.mocked(getSurvey).mockResolvedValue(null);
    const result = await getResponsesForSummary(mockSurveyId, 10);
    expect(result).toEqual([]);
  });

  test("throws DatabaseError on prisma failure", async () => {
    vi.mocked(prisma.response.findMany).mockRejectedValue(new Error("DB error"));
    await expect(getResponsesForSummary(mockSurveyId, 10)).rejects.toThrow("DB error");
  });

  test("getResponsesForSummary handles null contact properly", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: null,
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toBeNull();
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { surveyId: "survey-1" },
      })
    );
  });

  test("getResponsesForSummary extracts contact id and userId when contact exists", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: {
        id: "contact-1",
        directoryId: "directory-1",
        attributes: [
          { attributeKey: { key: "userId" }, value: "user-123" },
          { attributeKey: { key: "email" }, value: "test@example.com" },
        ],
      },
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: "contact-1",
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toEqual({
      id: "contact-1",
      userId: "user-123",
    });
  });

  test("getResponsesForSummary handles contact without userId attribute", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: {
        id: "contact-1",
        directoryId: "directory-1",
        attributes: [{ attributeKey: { key: "email" }, value: "test@example.com" }],
      },
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: "contact-1",
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toEqual({
      id: "contact-1",
      userId: undefined,
    });
  });

  test("getResponsesForSummary throws DatabaseError when Prisma throws PrismaClientKnownRequestError", async () => {
    vi.mocked(getSurvey).mockResolvedValue({ id: "survey-1" } as unknown as TSurvey);

    const prismaError = new Prisma.PrismaClientKnownRequestError("Database connection error", {
      code: "P2002",
      clientVersion: "4.0.0",
    });

    vi.mocked(prisma.response.findMany).mockRejectedValue(prismaError);

    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow(DatabaseError);
    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow("Database connection error");
  });

  test("getResponsesForSummary rethrows non-Prisma errors", async () => {
    vi.mocked(getSurvey).mockResolvedValue({ id: "survey-1" } as unknown as TSurvey);

    const genericError = new Error("Something else went wrong");
    vi.mocked(prisma.response.findMany).mockRejectedValue(genericError);

    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow("Something else went wrong");
    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow(Error);
    await expect(getResponsesForSummary("survey-1", 10)).rejects.not.toThrow(DatabaseError);
  });

  test("getSurveySummary throws DatabaseError when Prisma throws PrismaClientKnownRequestError from getDisplayCountBySurveyId", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // Mock prisma.response.findMany to return empty array so getResponsesForSummary succeeds
    vi.mocked(prisma.response.findMany).mockResolvedValue([]);

    const prismaError = new Prisma.PrismaClientKnownRequestError(
      "Database connection error from display count",
      {
        code: "P2002",
        clientVersion: "4.0.0",
      }
    );

    // Throw Prisma error from getDisplayCountBySurveyId to hit getSurveySummary's catch block
    vi.mocked(getDisplayCountBySurveyId).mockRejectedValue(prismaError);

    await expect(getSurveySummary("survey-1")).rejects.toThrow(DatabaseError);
    await expect(getSurveySummary("survey-1")).rejects.toThrow(
      "Database connection error from display count"
    );
  });

  test("getSurveySummary rethrows non-Prisma errors from getDisplayCountBySurveyId", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // Mock prisma.response.findMany to return empty array so getResponsesForSummary succeeds
    vi.mocked(prisma.response.findMany).mockResolvedValue([]);

    const genericError = new Error("Something else went wrong");
    vi.mocked(getDisplayCountBySurveyId).mockRejectedValue(genericError);

    await expect(getSurveySummary("survey-1")).rejects.toThrow("Something else went wrong");
    await expect(getSurveySummary("survey-1")).rejects.toThrow(Error);
    await expect(getSurveySummary("survey-1")).rejects.not.toThrow(DatabaseError);
  });

  test("getSurveySummary counts every response once across batches when ids differ from createdAt order", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // 5,100 responses, so the summary needs two 5,000-row batches. Ids follow insertion order but
    // createdAt does not, as with imported responses, and every timestamp is shared by three responses,
    // so the batch boundary falls inside a tie.
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + ((i * 7919) % 1700) * 1000),
      data: {},
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    vi.mocked(prisma.response.findMany).mockImplementation(createInMemoryResponseFindMany(rows) as never);
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(5100);
    vi.mocked(getQuotasSummary).mockResolvedValue([]);

    const result = await getSurveySummary("survey-1");

    const batches = await Promise.all(
      vi.mocked(prisma.response.findMany).mock.results.map((call) => call.value as Promise<typeof rows>)
    );
    const fetchedIds = batches.flat().map((response) => response.id);
    expect(batches).toHaveLength(2);
    expect(fetchedIds).toHaveLength(rows.length);
    expect(new Set(fetchedIds).size).toBe(rows.length);
    expect(result.meta.totalResponses).toBe(5100);
  });

  // ENG-3754: the summary folds each batch in before it fetches the next, so it never holds every
  // response. A response's answers throw if read once a later batch has been fetched.
  test("getSurveySummary reads each batch's responses before it fetches the next batch", async () => {
    const openText = {
      id: "q1",
      type: TSurveyElementTypeEnum.OpenText,
      headline: { default: "Tell us more" },
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    } as unknown as TSurveyElement;
    vi.mocked(getSurvey).mockResolvedValue({
      ...mockBaseSurvey,
      blocks: [{ id: "blk", name: "Block", elements: [openText] }] as unknown as TSurvey["blocks"],
    });

    let fetchCount = 0;
    const fetchedIn = new WeakMap<object, number>();
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + i * 1000),
      data: new Proxy<Record<string, unknown>>(
        { q1: `answer ${i}` },
        {
          get: (target, key, receiver) => {
            if ((fetchedIn.get(receiver) ?? fetchCount) < fetchCount) {
              throw new Error("read a response after the next batch was fetched");
            }
            return Reflect.get(target, key, receiver) as unknown;
          },
        }
      ),
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    const findMany = createInMemoryResponseFindMany(rows);
    const trackedFindMany: typeof findMany = async (args) => {
      const batch = await findMany(args);
      fetchCount++;
      batch.forEach((row) => fetchedIn.set(row.data, fetchCount));
      return batch;
    };
    vi.mocked(prisma.response.findMany).mockImplementation(trackedFindMany as never);
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(5100);
    vi.mocked(getQuotasSummary).mockResolvedValue([]);

    const result = await getSurveySummary(mockSurveyId);

    expect(fetchCount).toBe(2);
    expect(result.meta.totalResponses).toBe(5100);
    expect(result.summary[0]).toMatchObject({ responseCount: 5100 });
  });

  test("getResponsesForSummary applies cursor-based pagination without replacing the filter", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-2",
      data: {},
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: null,
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10, undefined, {
      id: "cursor-response-id",
      createdAt: new Date(Date.UTC(2026, 0, 1)),
    });

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("response-2");

    // The cursor condition is ANDed with the filter's where instead of overwriting part of it.
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ surveyId: "survey-1" }, expect.anything()] },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
    );
  });
  // ENG-3754: a filtered summary counts each batch's displays before it fetches the next batch, so it
  // never holds every matching id. The display count is one row per response, so the counts add up.
  test("getSurveySummary counts a filtered summary's displays one batch at a time", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + i * 1000),
      data: {},
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    // Records when each fetch starts and each count finishes, so the test fails if the ids are
    // kept and counted later.
    const events: string[] = [];
    const findMany = createInMemoryResponseFindMany(rows);
    const trackedFindMany: typeof findMany = async (args) => {
      events.push("fetch");
      return findMany(args);
    };
    vi.mocked(prisma.response.findMany).mockImplementation(trackedFindMany as never);
    vi.mocked(getDisplayCountBySurveyId).mockImplementation(async (_surveyId, filters) => {
      await Promise.resolve();
      events.push("count done");
      return (filters?.responseIds?.length ?? 0) * 2;
    });
    vi.mocked(getQuotasSummary).mockResolvedValue([]);
    const createdAt = { min: new Date(start), max: new Date(start + 10_000_000) };

    const result = await getSurveySummary("survey-1", { finished: true, createdAt });

    expect(events).toEqual(["fetch", "count done", "fetch", "count done"]);
    const calls = vi.mocked(getDisplayCountBySurveyId).mock.calls;
    expect(calls.map(([, filters]) => filters?.responseIds?.length)).toEqual([5000, 100]);
    expect(calls.every(([, filters]) => filters?.createdAt === createdAt)).toBe(true);
    expect(new Set(calls.flatMap(([, filters]) => filters?.responseIds ?? [])).size).toBe(5100);
    expect(result.meta.displayCount).toBe(10200);
  });
});

describe("Address and ContactInfo question types", () => {
  test("getQuestionSummary correctly processes Address question with valid responses", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: true,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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

    const responses = malformedResponses([
      {
        id: "response-1",
        data: {
          "address-q1": [
            { type: "line1", value: "123 Main St" },
            { type: "city", value: "San Francisco" },
            { type: "state", value: "CA" },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "address-q1": [
            { type: "line1", value: "456 Oak Ave" },
            { type: "city", value: "Seattle" },
            { type: "state", value: "WA" },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "address-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);
    expect(entry.samples[0].value).toEqual(responses[0].data["address-q1"]);
    expect(entry.samples[1].value).toEqual(responses[1].data["address-q1"]);
  });

  test("getQuestionSummary correctly processes ContactInfo question with valid responses", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email", "phone"],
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

    const responses = malformedResponses([
      {
        id: "response-1",
        data: {
          "contact-q1": [
            { type: "firstName", value: "John" },
            { type: "lastName", value: "Doe" },
            { type: "email", value: "john@example.com" },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "contact-q1": [
            { type: "firstName", value: "Jane" },
            { type: "lastName", value: "Smith" },
            { type: "email", value: "jane@example.com" },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "contact-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);
    expect(entry.samples[0].value).toEqual(responses[0].data["contact-q1"]);
    expect(entry.samples[1].value).toEqual(responses[1].data["contact-q1"]);
  });

  test("getQuestionSummary handles empty array answers for Address type", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: false,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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
        data: { "address-q1": [] }, // Empty array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "address-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(0); // Should be 0 as empty array doesn't count as response
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary handles non-array answers for ContactInfo type", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email", "phone"],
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
        data: { "contact-q1": "Not an array" }, // String instead of array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "contact-q1": { name: "John" } }, // Object instead of array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No data for this question
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "contact-q1", impressions: 3, dropOffCount: 3, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(0); // Should be 0 as no valid responses
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary handles mix of valid and invalid responses for Address type", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: true,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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

    // One valid response, one invalid
    const responses = malformedResponses([
      {
        id: "response-1",
        data: {
          "address-q1": [
            { type: "line1", value: "123 Main St" },
            { type: "city", value: "San Francisco" },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "address-q1": "Invalid format" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "address-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(1); // Should be 1 as only one valid response
    expect(entry.samples).toHaveLength(1);
    expect(entry.samples[0].value).toEqual(responses[0].data["address-q1"]);
  });

  test("getQuestionSummary applies VALUES_LIMIT correctly for ContactInfo type", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email"],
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

    // Create 100 responses (more than VALUES_LIMIT which is 50)
    const responses = malformedResponses(
      Array.from({ length: 100 }, (_, i) => ({
        id: `response-${i}`,
        data: {
          "contact-q1": [
            { type: "firstName", value: `First${i}` },
            { type: "lastName", value: `Last${i}` },
            { type: "email", value: `user${i}@example.com` },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      }))
    );

    const dropOff = [
      { elementId: "contact-q1", impressions: 100, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(100); // All responses are valid
    expect(entry.samples).toHaveLength(50); // Limited to VALUES_LIMIT (50)
  });
});

describe("Matrix question type tests", () => {
  test("getQuestionSummary correctly processes Matrix question with valid responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
        { id: "row-3", label: { default: "Price" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Average" } },
        { id: "col-3", label: { default: "Good" } },
        { id: "col-4", label: { default: "Excellent" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good",
            Quality: "Excellent",
            Price: "Average",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Speed: "Average",
            Quality: "Good",
            Price: "Poor",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Verify Speed row
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(2);
    expect(speedRow?.columnPercentages).toHaveLength(4); // 4 columns
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(50);
    expect(
      speedRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);

    // Verify Quality row
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(2);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Excellent"
      )?.percentage
    ).toBe(50);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Good"
      )?.percentage
    ).toBe(50);

    // Verify Price row
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(2);
    expect(
      priceRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Poor")
        ?.percentage
    ).toBe(50);
    expect(
      priceRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);
  });

  // The schema lets two rows (or columns) share an id: each keeps its own count.
  test("getQuestionSummary counts rows and columns that share an id separately", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "x", label: { default: "A" } },
        { id: "x", label: { default: "B" } },
      ],
      columns: [
        { id: "y", label: { default: "Yes" } },
        { id: "y", label: { default: "No" } },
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
        data: { "matrix-q1": { A: "Yes", B: "No" } },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];
    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.data.map((row) => [row.rowLabel, row.totalResponsesForRow, row.columnPercentages])).toEqual([
      [
        "A",
        1,
        [
          { column: "Yes", percentage: 100 },
          { column: "No", percentage: 0 },
        ],
      ],
      [
        "B",
        1,
        [
          { column: "Yes", percentage: 0 },
          { column: "No", percentage: 100 },
        ],
      ],
    ]);
  });

  test("getQuestionSummary correctly processes Matrix question with non-default language responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects", es: "Califica estos aspectos" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed", es: "Velocidad" } },
        { id: "row-2", label: { default: "Quality", es: "Calidad" } },
        { id: "row-3", label: { default: "Price", es: "Precio" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor", es: "Malo" } },
        { id: "col-2", label: { default: "Average", es: "Promedio" } },
        { id: "col-3", label: { default: "Good", es: "Bueno" } },
        { id: "col-4", label: { default: "Excellent", es: "Excelente" } },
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
      languages: [{ language: { code: "es" }, default: false }],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    // Spanish response with Spanish labels
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: {
          "matrix-q1": {
            Velocidad: "Bueno",
            Calidad: "Excelente",
            Precio: "Promedio",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "es",
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    // Mock getLocalizedValue for this test
    const getLocalizedValueOriginal = getLocalizedValue;
    vi.mocked(getLocalizedValue).mockImplementation((obj, langCode) => {
      if (!obj) return "";

      if (langCode === "es" && typeof obj === "object" && "es" in obj) {
        return obj.es;
      }

      if (typeof obj === "object" && "default" in obj) {
        return obj.default;
      }

      return "";
    });

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    // Reset the mock after test
    vi.mocked(getLocalizedValue).mockImplementation(getLocalizedValueOriginal);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // Verify Speed row with localized values mapped to default language
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(1);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Verify Quality row
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(1);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Excellent"
      )?.percentage
    ).toBe(100);

    // Verify Price row
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(1);
    expect(
      priceRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(100);
  });

  test("getQuestionSummary handles missing or invalid data for Matrix questions", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: false,
      rows: [{ default: "Speed" }, { default: "Quality" }],
      columns: [{ default: "Poor" }, { default: "Good" }],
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
        data: {}, // No matrix data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": "Not an object", // Invalid format - not an object
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: {
          "matrix-q1": {}, // Empty object
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: {
          "matrix-q1": {
            Speed: "Invalid", // Value not in columns
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 4, dropOffCount: 4, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(3); // Count is 3 because responses 2, 3, and 4 have the "matrix-q1" property

    // All rows should have zero responses for all columns
    entry.data.forEach(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => {
        expect(row.totalResponsesForRow).toBe(0);
        row.columnPercentages.forEach((col: { column: string; percentage: number }) => {
          expect(col.percentage).toBe(0);
        });
      }
    );
  });

  test("getQuestionSummary handles partial and incomplete matrix responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
        { id: "row-3", label: { default: "Price" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Average" } },
        { id: "col-3", label: { default: "Good" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good",
            // Quality is missing
            Price: "Average",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Speed: "Average",
            Quality: "Good",
            Price: "Poor",
            ExtraRow: "Poor", // Row not in question definition
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Verify Speed row - both responses provided data
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(2);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(50);
    expect(
      speedRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);

    // Verify Quality row - only one response provided data
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(1);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Good"
      )?.percentage
    ).toBe(100);

    // Verify Price row - both responses provided data
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(2);

    // ExtraRow should not appear in the summary
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "ExtraRow"
      )
    ).toBeUndefined();
  });

  test("getQuestionSummary handles zero responses for Matrix question correctly", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [{ default: "Speed" }, { default: "Quality" }],
      columns: [{ default: "Poor" }, { default: "Good" }],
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

    // No responses with matrix data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-question": "value" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(0);

    // All rows should have proper structure but zero counts
    expect(entry.data).toHaveLength(2); // 2 rows

    entry.data.forEach(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => {
        expect(row.columnPercentages).toHaveLength(2); // 2 columns
        expect(row.totalResponsesForRow).toBe(0);
        expect(row.columnPercentages[0].percentage).toBe(0);
        expect(row.columnPercentages[1].percentage).toBe(0);
      }
    );
  });

  test("getQuestionSummary handles Matrix question with mixed valid and invalid column values", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
        { id: "row-3", label: { default: "Price" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Average" } },
        { id: "col-3", label: { default: "Good" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good", // Valid
            Quality: "Invalid Column", // Invalid
            Price: "Average", // Valid
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // Speed row should have a valid response
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(1);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no valid responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);
    qualityRow?.columnPercentages.forEach((col: { column: string; percentage: number }) => {
      expect(col.percentage).toBe(0);
    });

    // Price row should have a valid response
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(1);
    expect(
      priceRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(100);
  });

  test("getQuestionSummary handles Matrix question with invalid row labels", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Good" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good", // Valid
            InvalidRow: "Poor", // Invalid row
            AnotherInvalidRow: "Good", // Invalid row
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // There should only be rows for the defined question rows
    expect(entry.data).toHaveLength(2); // 2 rows

    // Speed row should have a valid response
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(1);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);

    // Invalid rows should not appear in the summary
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "InvalidRow"
      )
    ).toBeUndefined();
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "AnotherInvalidRow"
      )
    ).toBeUndefined();
  });

  test("getQuestionSummary handles Matrix question with mixed language responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects", fr: "Évaluez ces aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed", fr: "Vitesse" } },
        { id: "row-2", label: { default: "Quality", fr: "Qualité" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor", fr: "Médiocre" } },
        { id: "col-2", label: { default: "Good", fr: "Bon" } },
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
      languages: [
        { language: { code: "en" }, default: true },
        { language: { code: "fr" }, default: false },
      ],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: {
          "matrix-q1": {
            Speed: "Good", // English
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Vitesse: "Bon", // French
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "fr",
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    // Mock getLocalizedValue to handle our specific test case
    const originalGetLocalizedValue = getLocalizedValue;
    vi.mocked(getLocalizedValue).mockImplementation((obj, langCode) => {
      if (!obj) return "";

      if (langCode === "fr" && typeof obj === "object" && "fr" in obj) {
        return obj.fr;
      }

      if (typeof obj === "object" && "default" in obj) {
        return obj.default;
      }

      return "";
    });

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    // Reset mock
    vi.mocked(getLocalizedValue).mockImplementation(originalGetLocalizedValue);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Speed row should have both responses
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(2);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);
  });

  test("getQuestionSummary handles Matrix question with null response data", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [{ default: "Speed" }, { default: "Quality" }],
      columns: [{ default: "Poor" }, { default: "Good" }],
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

    const responses = malformedResponses([
      {
        id: "response-1",
        data: {
          "matrix-q1": null, // Null response data
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(0); // Counts as response even with null data

    // Both rows should have zero responses
    entry.data.forEach(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => {
        expect(row.totalResponsesForRow).toBe(0);
        row.columnPercentages.forEach((col: { column: string; percentage: number }) => {
          expect(col.percentage).toBe(0);
        });
      }
    );
  });
});

describe("NPS question type tests", () => {
  test("getQuestionSummary correctly processes NPS question with valid responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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
        data: { "nps-q1": 10 }, // Promoter (9-10)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "nps-q1": 7 }, // Passive (7-8)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "nps-q1": 3 }, // Detractor (0-6)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "nps-q1": 9 }, // Promoter (9-10)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(4);

    // NPS score = (promoters - detractors) / total * 100
    // Promoters: 2, Detractors: 1, Total: 4
    // (2 - 1) / 4 * 100 = 25
    expect(entry.score).toBe(25);

    // Verify promoters
    expect(entry.promoters.count).toBe(2);
    expect(entry.promoters.percentage).toBe(50); // 2/4 * 100

    // Verify passives
    expect(entry.passives.count).toBe(1);
    expect(entry.passives.percentage).toBe(25); // 1/4 * 100

    // Verify detractors
    expect(entry.detractors.count).toBe(1);
    expect(entry.detractors.percentage).toBe(25); // 1/4 * 100

    // Verify dismissed (none in this test)
    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles NPS question with dismissed responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: false,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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
        data: { "nps-q1": 10 }, // Promoter
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 5 },
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No answer but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 3 },
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No answer but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 2 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(3);

    // NPS score = (promoters - detractors) / total * 100
    // Promoters: 1, Detractors: 0, Total: 3
    // (1 - 0) / 3 * 100 = 33.33
    expect(entry.score).toBe(33.33);

    // Verify promoters
    expect(entry.promoters.count).toBe(1);
    expect(entry.promoters.percentage).toBe(33.33); // 1/3 * 100

    // Verify dismissed
    expect(entry.dismissed.count).toBe(2);
    expect(entry.dismissed.percentage).toBe(66.67); // 2/3 * 100
  });

  test("getQuestionSummary handles NPS question with no responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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

    // No responses with NPS data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No NPS data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(0);
    expect(entry.score).toBe(0);

    expect(entry.promoters.count).toBe(0);
    expect(entry.promoters.percentage).toBe(0);

    expect(entry.passives.count).toBe(0);
    expect(entry.passives.percentage).toBe(0);

    expect(entry.detractors.count).toBe(0);
    expect(entry.detractors.percentage).toBe(0);

    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles NPS question with invalid values", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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

    const responses = malformedResponses([
      {
        id: "response-1",
        data: { "nps-q1": "invalid" }, // String instead of number
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "nps-q1": null }, // Null value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "nps-q1": 5 }, // Valid detractor
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "nps-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(1); // Only one valid response

    // Only one valid response is a detractor
    expect(entry.detractors.count).toBe(1);
    expect(entry.detractors.percentage).toBe(100);

    // Score should be -100 since all valid responses are detractors
    expect(entry.score).toBe(-100);
  });
});

describe("Rating question type tests", () => {
  test("getQuestionSummary correctly processes Rating question with valid responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: true,
      scale: "number",
      range: 5, // 1-5 rating
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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
        data: { "rating-q1": 5 }, // Highest rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "rating-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "rating-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "rating-q1": 5 }, // Another highest rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(4);

    // Average rating = (5 + 4 + 3 + 5) / 4 = 4.25
    expect(entry.average).toBe(4.25);

    // Verify each rating option count and percentage
    const rating5 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 5
    );
    expect(rating5?.count).toBe(2);
    expect(rating5?.percentage).toBe(50); // 2/4 * 100

    const rating4 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 4
    );
    expect(rating4?.count).toBe(1);
    expect(rating4?.percentage).toBe(25); // 1/4 * 100

    const rating3 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 3
    );
    expect(rating3?.count).toBe(1);
    expect(rating3?.percentage).toBe(25); // 1/4 * 100

    const rating2 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 2
    );
    expect(rating2?.count).toBe(0);
    expect(rating2?.percentage).toBe(0);

    const rating1 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 1
    );
    expect(rating1?.count).toBe(0);
    expect(rating1?.percentage).toBe(0);

    // Verify dismissed (none in this test)
    expect(entry.dismissed.count).toBe(0);
  });

  test("getQuestionSummary handles Rating question with dismissed responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: false,
      scale: "number",
      range: 5,
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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
        data: { "rating-q1": 5 }, // Valid rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 3 },
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No answer, but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 2 },
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No answer, but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 4 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(1); // Only one valid rating
    expect(entry.average).toBe(5); // Average of the one valid rating

    // Verify dismissed count
    expect(entry.dismissed.count).toBe(2);
  });

  test("getQuestionSummary handles Rating question with no responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: true,
      scale: "number",
      range: 5,
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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

    // No responses with rating data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No rating data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(0);
    expect(entry.average).toBe(0);

    // Verify all ratings have 0 count and percentage
    entry.choices.forEach(
      (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
        expect(choice.count).toBe(0);
        expect(choice.percentage).toBe(0);
      }
    );

    // Verify dismissed is 0
    expect(entry.dismissed.count).toBe(0);
  });
});

describe("PictureSelection question type tests", () => {
  test("getQuestionSummary correctly processes PictureSelection with valid responses", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
        { id: "img3", imageUrl: "https://example.com/img3.jpg" },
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
        data: { "picture-q1": ["img1", "img3"] },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "picture-q1": ["img2"] },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(2);
    expect(entry.selectionCount).toBe(3); // Total selections: img1, img2, img3

    // Check individual choice counts
    const img1 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img1"
    );
    expect(img1?.count).toBe(1);
    expect(img1?.percentage).toBe(50);

    const img2 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img2"
    );
    expect(img2?.count).toBe(1);
    expect(img2?.percentage).toBe(50);

    const img3 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img3"
    );
    expect(img3?.count).toBe(1);
    expect(img3?.percentage).toBe(50);
  });

  test("getQuestionSummary handles PictureSelection with no valid responses", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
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
        data: { "picture-q1": "not-an-array" }, // Invalid format
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 2, dropOffCount: 2, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(0);
    expect(entry.selectionCount).toBe(0);

    // All choices should have zero count
    entry.choices.forEach(
      (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
        expect(choice.count).toBe(0);
        expect(choice.percentage).toBe(0);
      }
    );
  });

  test("getQuestionSummary handles PictureSelection with invalid choice ids", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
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
        data: { "picture-q1": ["invalid-id", "img1"] }, // One valid, one invalid ID
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(1);
    expect(entry.selectionCount).toBe(2); // Total selections including invalid one

    // img1 should be counted
    const img1 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img1"
    );
    expect(img1?.count).toBe(1);
    expect(img1?.percentage).toBe(100);

    // img2 should not be counted
    const img2 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img2"
    );
    expect(img2?.count).toBe(0);
    expect(img2?.percentage).toBe(0);

    // Invalid ID should not appear in choices
    expect(
      entry.choices.find((c: { id: string; count: number; percentage: number }) => c.id === "invalid-id")
    ).toBeUndefined();
  });
});

describe("CTA question type tests", () => {
  test("getQuestionSummary correctly processes CTA with valid responses", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Would you like to try our product?" },
      buttonLabel: { default: "Try Now" },
      buttonExternal: true,
      buttonUrl: "https://example.com",
      required: true,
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
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "cta-q1": "dismissed" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 5, // 5 total impressions (including 2 that didn't respond)
        dropOffCount: 0,
        dropOffPercentage: 0,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CTA);
    expect(entry.responseCount).toBe(3);
    expect(entry.impressionCount).toBe(5);
    expect(entry.clickCount).toBe(2);
    expect(entry.skipCount).toBe(1);

    // CTR calculation: clicks / impressions * 100
    expect(entry.ctr.count).toBe(2);
    expect(entry.ctr.percentage).toBe(40); // (2/5)*100 = 40%
  });

  test("getQuestionSummary handles CTA with no responses", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Would you like to try our product?" },
      buttonLabel: { default: "Try Now" },
      buttonExternal: true,
      buttonUrl: "https://example.com",
      required: false,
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
        data: {}, // No data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 3, // 3 total impressions
        dropOffCount: 3,
        dropOffPercentage: 100,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CTA);
    expect(entry.responseCount).toBe(0);
    expect(entry.impressionCount).toBe(3);
    expect(entry.clickCount).toBe(0);
    expect(entry.skipCount).toBe(0);

    expect(entry.ctr.count).toBe(0);
    expect(entry.ctr.percentage).toBe(0);
  });

  test("getQuestionSummary skips CTA summary when buttonExternal is false", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Internal CTA" },
      buttonLabel: { default: "Continue" },
      buttonExternal: false, // Internal button - no CTR tracking
      required: false,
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
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 1,
        dropOffCount: 0,
        dropOffPercentage: 0,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary: unknown = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      dropOff
    );

    // CTA with buttonExternal: false should not generate a summary
    expect(summary).toHaveLength(0);
  });
});

describe("Consent question type tests", () => {
  test("getQuestionSummary correctly processes Consent with valid responses", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: true,
      label: { default: "I agree to the terms" },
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
        data: { "consent-q1": "accepted" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // Nothing, but time was spent so it's dismissed
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "consent-q1": 5 },
        finished: true,
      },
      {
        id: "response-3",
        data: { "consent-q1": "accepted" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(3);

    // 2 accepted / 3 total = 66.67%
    expect(entry.accepted.count).toBe(2);
    expect(entry.accepted.percentage).toBe(66.67);

    // 1 dismissed / 3 total = 33.33%
    expect(entry.dismissed.count).toBe(1);
    expect(entry.dismissed.percentage).toBe(33.33);
  });

  test("getQuestionSummary handles Consent with no responses", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: false,
      label: { default: "I agree to the terms" },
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
        data: { "other-q": "value" }, // No consent data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(0);
    expect(entry.accepted.count).toBe(0);
    expect(entry.accepted.percentage).toBe(0);
    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles Consent with invalid values", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: true,
      label: { default: "I agree to the terms" },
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
        data: { "consent-q1": "invalid-value" }, // Invalid value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "consent-q1": 3 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(1); // Counted as response due to ttc
    expect(entry.accepted.count).toBe(0); // Not accepted
    expect(entry.dismissed.count).toBe(1); // Counted as dismissed
  });
});

describe("Date question type tests", () => {
  test("getQuestionSummary correctly processes Date question with valid responses", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
      required: true,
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
        data: { "date-q1": "2023-01-15" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "date-q1": "1990-05-20" },
        updatedAt: new Date(),
        contact: { id: "contact-1", userId: "user-1" },
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "date-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);

    // Check sample values
    expect(entry.samples[0].value).toBe("2023-01-15");
    expect(entry.samples[1].value).toBe("1990-05-20");

    // Check contact information is preserved
    expect(entry.samples[1].contact).toEqual({ id: "contact-1", userId: "user-1" });
  });

  test("getQuestionSummary handles Date question with no responses", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
      required: false,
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
        data: {}, // No date data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "date-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(0);
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary applies VALUES_LIMIT correctly for Date question", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
      required: true,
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

    // Create 100 responses (more than VALUES_LIMIT which is 50)
    const responses = Array.from({ length: 100 }, (_, i) => ({
      id: `response-${i}`,
      data: { "date-q1": `2023-01-${(i % 28) + 1}` },
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      ttc: {},
      finished: true,
    }));

    const dropOff = [
      { elementId: "date-q1", impressions: 100, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(100);
    expect(entry.samples).toHaveLength(50); // Limited to VALUES_LIMIT (50)
  });
});

describe("FileUpload question type tests", () => {
  test("getQuestionSummary correctly processes FileUpload question with valid responses", async () => {
    const question = {
      id: "file-q1",
      type: TSurveyElementTypeEnum.FileUpload,
      headline: { default: "Upload your documents" },
      required: true,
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
        data: {
          "file-q1": ["https://example.com/file1.pdf", "https://example.com/file2.jpg"],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "file-q1": ["https://example.com/file3.docx"],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "file-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.FileUpload);
    expect(entry.responseCount).toBe(2);
    expect(entry.files).toHaveLength(2);

    // Check file values
    expect(entry.files[0].value).toEqual(["https://example.com/file1.pdf", "https://example.com/file2.jpg"]);
    expect(entry.files[1].value).toEqual(["https://example.com/file3.docx"]);
  });

  test("getQuestionSummary handles FileUpload question with no responses", async () => {
    const question = {
      id: "file-q1",
      type: TSurveyElementTypeEnum.FileUpload,
      headline: { default: "Upload your documents" },
      required: false,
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
        data: {}, // No file data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "file-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.FileUpload);
    expect(entry.responseCount).toBe(0);
    expect(entry.files).toHaveLength(0);
  });
});

describe("Signature question type tests", () => {
  test("getElementSummary counts signed and skipped answers and lists the signed ones", async () => {
    const element = {
      id: "sig-q1",
      type: TSurveyElementTypeEnum.Signature,
      headline: { default: "Sign here" },
      required: false,
      allowTypedSignature: true,
    };
    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [element] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;
    const url = "/storage/ws/private/surveys/survey-1/elements/sig-q1/signature--fid--abc.png";
    const base = {
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      finished: true,
    };
    const responses: TSummaryResponse[] = [
      { ...base, id: "r1", data: { "sig-q1": url }, ttc: {} },
      { ...base, id: "r2", data: { "sig-q1": "" }, ttc: {} },
      { ...base, id: "r3", data: {}, ttc: {} },
    ];

    const summary = (await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      []
    )) as TSurveyElementSummarySignature[];

    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      type: TSurveyElementTypeEnum.Signature,
      signedCount: 1,
      skippedCount: 1,
      responseCount: 2,
    });
    expect(summary[0].signatures).toEqual([expect.objectContaining({ id: "r1", value: url })]);
  });
});

describe("Cal question type tests", () => {
  test("getQuestionSummary correctly processes Cal with valid responses", async () => {
    const question = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: true,
      calUserName: "test-user",
      calEventSlug: "15min",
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
        data: { "cal-q1": "booked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // Skipped but spent time
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "cal-q1": 10 },
        finished: true,
      },
      {
        id: "response-3",
        data: { "cal-q1": "booked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(3);

    // 2 booked / 3 total = 66.67%
    expect(entry.booked.count).toBe(2);
    expect(entry.booked.percentage).toBe(66.67);

    // 1 skipped / 3 total = 33.33%
    expect(entry.skipped.count).toBe(1);
    expect(entry.skipped.percentage).toBe(33.33);
  });

  test("getQuestionSummary handles Cal with no responses", async () => {
    const element = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: false,
      calUserName: "test-user",
      calEventSlug: "15min",
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [element],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No Cal data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(0);
    expect(entry.booked.count).toBe(0);
    expect(entry.booked.percentage).toBe(0);
    expect(entry.skipped.count).toBe(0);
    expect(entry.skipped.percentage).toBe(0);
  });

  test("getQuestionSummary handles Cal with invalid values", async () => {
    const question = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: true,
      calUserName: "test-user",
      calEventSlug: "15min",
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
        data: { "cal-q1": "invalid-value" }, // Invalid value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "cal-q1": 5 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(1); // Counted as response due to ttc
    expect(entry.booked.count).toBe(0);
    expect(entry.skipped.count).toBe(1); // Counted as skipped
  });
});

describe("CSAT question type tests", () => {
  test("getElementSummary correctly processes CSAT question with valid responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
      range: 5,
      lowerLabel: { default: "Very unsatisfied" },
      upperLabel: { default: "Very satisfied" },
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
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "csat-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "csat-q1": 2 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "csat-q1": 1 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(4);

    // Average = (5 + 4 + 2 + 1) / 4 = 3.0
    expect(entry.average).toBe(3);

    // CSAT: satisfied = ratings 4 + 5 = 2 out of 4
    expect(entry.csat.satisfiedCount).toBe(2);
    expect(entry.csat.satisfiedPercentage).toBe(50);

    // Verify choice distribution
    const rating5 = entry.choices.find((c) => c.rating === 5);
    expect(rating5?.count).toBe(1);
    expect(rating5?.percentage).toBe(25);

    const rating4 = entry.choices.find((c) => c.rating === 4);
    expect(rating4?.count).toBe(1);
    expect(rating4?.percentage).toBe(25);

    const rating2 = entry.choices.find((c) => c.rating === 2);
    expect(rating2?.count).toBe(1);
    expect(rating2?.percentage).toBe(25);

    const rating1 = entry.choices.find((c) => c.rating === 1);
    expect(rating1?.count).toBe(1);
    expect(rating1?.percentage).toBe(25);

    expect(entry.dismissed.count).toBe(0);
  });

  test("getElementSummary handles CSAT question with dismissed responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: false,
      scale: "smiley",
      range: 5,
      lowerLabel: { default: "Very unsatisfied" },
      upperLabel: { default: "Very satisfied" },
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
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 3 },
        finished: true,
      },
      {
        id: "response-2",
        data: {},
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 2 },
        finished: true,
      },
      {
        id: "response-3",
        data: {},
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 4 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(1);
    expect(entry.average).toBe(5);
    expect(entry.dismissed.count).toBe(2);
    expect(entry.csat.satisfiedCount).toBe(1);
    expect(entry.csat.satisfiedPercentage).toBe(100);
  });

  test("getElementSummary handles CSAT question with no valid responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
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
      { elementId: "csat-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(0);
    expect(entry.average).toBe(0);
    expect(entry.csat.satisfiedCount).toBe(0);
    expect(entry.csat.satisfiedPercentage).toBe(0);
    expect(entry.choices.every((c) => c.count === 0)).toBe(true);
  });

  test("getElementSummary CSAT correctly identifies satisfied ratings (4 and 5 only)", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
      range: 5,
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    // 3 satisfied (4,5,5), 2 not satisfied (1,3)
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r2",
        data: { "csat-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r3",
        data: { "csat-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r4",
        data: { "csat-q1": 1 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r5",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 5, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);

    // satisfied = ratings 4 and 5 = 3 out of 5
    expect(entry.csat.satisfiedCount).toBe(3);
    expect(entry.csat.satisfiedPercentage).toBe(60);
  });
});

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
