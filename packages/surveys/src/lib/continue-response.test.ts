import { describe, expect, test, vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { type TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { getContinuedLanguage } from "@formbricks/types/surveys/continued-language";
import { type TContinueResponseInput, continueResponse } from "./continue-response";

/**
 * Continuing an unfinished survey invite (ADR 0090): the survey replays itself from the start over the
 * earlier answers, with the function the Next button uses, and opens on the first block on that path that
 * was never submitted. Plain survey and answers in, where the survey opens and what it holds out.
 */

vi.mock("@/lib/i18n", () => ({
  getLocalizedValue: vi.fn((value, language) =>
    typeof value === "object" ? value[language] || value["default"] || "" : value
  ),
  getTranslations: () => (key: string) => key,
}));

type TElement = Record<string, unknown> & { id: string };

const text = (id: string, extra: Record<string, unknown> = {}): TElement => ({
  id,
  type: TSurveyElementTypeEnum.OpenText,
  headline: { default: id },
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
  ...extra,
});

const single = (id: string, labels: string[], extra: Record<string, unknown> = {}): TElement => ({
  id,
  type: TSurveyElementTypeEnum.MultipleChoiceSingle,
  headline: { default: id },
  required: false,
  choices: labels.map((label) => ({ id: label.toLowerCase(), label: { default: label } })),
  ...extra,
});

const block = (id: string, elements: TElement[], logic?: TSurveyBlockLogic[]) => ({
  id,
  name: id,
  elements,
  ...(logic ? { logic } : {}),
});

const scoreVariables = [{ id: "score", name: "score", type: "number" as const, value: 0 }];

const makeSurvey = (blocks: ReturnType<typeof block>[], extra: Record<string, unknown> = {}) =>
  ({
    id: "survey1",
    name: "Survey",
    blocks,
    endings: [{ id: "end1", type: "endScreen", headline: { default: "Thanks" } }],
    variables: scoreVariables,
    embeddedFields: embeddedFieldsFromLegacyInput({ variables: scoreVariables }),
    welcomeCard: { enabled: true },
    languages: [],
    ...extra,
  }) as unknown as TJsWorkspaceStateSurvey;

const answerEquals = (elementId: string, value: string) => ({
  id: `cond-${elementId}`,
  connector: "and" as const,
  conditions: [
    {
      id: `c-${elementId}`,
      operator: "equals" as const,
      leftOperand: { type: "element" as const, value: elementId },
      rightOperand: { type: "static" as const, value },
    },
  ],
});

const addOneToScore: TSurveyBlockLogic = {
  id: "add-one",
  conditions: { id: "always", connector: "and", conditions: [] },
  actions: [
    {
      id: "a1",
      objective: "calculate",
      variableId: "score",
      operator: "add",
      value: { type: "static", value: 1 },
    },
  ],
};

const replay = (
  survey: TJsWorkspaceStateSurvey,
  data: TResponseData,
  ttc: TResponseTtc,
  overrides: Partial<TContinueResponseInput> = {}
) =>
  continueResponse({
    survey,
    continued: { data, ttc },
    responseData: {},
    variables: { score: 0 },
    selectedLanguage: "default",
    reservedFieldValues: {},
    startBlockId: undefined,
    preselections: {},
    ...overrides,
  });

const threeBlocks = makeSurvey([
  block("b1", [text("q1")]),
  block("b2", [text("q2")]),
  block("b3", [text("q3")]),
]);

describe("where the survey opens", () => {
  test("on the first block on the path that was never submitted, never on the welcome card", () => {
    const result = replay(threeBlocks, { q1: "a" }, { q1: 1000 });

    expect(result?.blockId).toBe("b2");
    expect(result?.history).toEqual(["b1"]);
  });

  test("with no answer at all, on the first block", () => {
    const result = replay(threeBlocks, {}, {});

    expect(result?.blockId).toBe("b1");
    expect(result?.history).toEqual([]);
  });

  test("a skipped optional question (a time, no answer) is not asked again", () => {
    const result = replay(threeBlocks, { q2: "b" }, { q1: 400, q2: 900 });

    expect(result?.blockId).toBe("b3");
    expect(result?.history).toEqual(["b1", "b2"]);
  });

  test("a required question without an answer stops the replay, even with a recorded time", () => {
    const survey = makeSurvey([block("b1", [text("q1", { required: true })]), block("b2", [text("q2")])]);

    expect(replay(survey, {}, { q1: 400 })?.blockId).toBe("b1");
  });

  test("follows the path the logic took, not the order of the blocks", () => {
    const survey = makeSurvey([
      block(
        "b1",
        [text("q1")],
        [
          {
            id: "jump",
            conditions: answerEquals("q1", "skip"),
            actions: [{ id: "j", objective: "jumpToBlock", target: "b3" }],
          },
        ]
      ),
      block("b2", [text("q2")]),
      block("b3", [text("q3")]),
      block("b4", [text("q4")]),
    ]);

    const result = replay(survey, { q1: "skip", q3: "c" }, { q1: 100, q3: 100 });

    expect(result?.blockId).toBe("b4");
    expect(result?.history).toEqual(["b1", "b3"]);
  });

  test("when every block on the path was submitted, on the last block with its answers shown", () => {
    const result = replay(threeBlocks, { q1: "a", q2: "b", q3: "c" }, { q1: 1, q2: 1, q3: 1 });

    expect(result?.blockId).toBe("b3");
    expect(result?.history).toEqual(["b1", "b2"]);
    expect(result?.responseData).toEqual({ q1: "a", q2: "b", q3: "c" });
  });
});

describe("what the replay rebuilds", () => {
  test("the answers, the time per question and the Embedded Data the survey loaded with", () => {
    const result = replay(
      threeBlocks,
      { q1: "a", q3: "later" },
      { q1: 1000, q3: 50 },
      {
        responseData: { agent: "Kim" },
      }
    );

    expect(result?.responseData).toEqual({ agent: "Kim", q1: "a", q3: "later" });
    expect(result?.ttc).toEqual({ q1: 1000, q3: 50 });
  });

  test("a Set value from its starting value, so nothing is counted twice, and the values Back returns to", () => {
    const survey = makeSurvey([
      block("b1", [text("q1")], [addOneToScore]),
      block("b2", [text("q2")], [addOneToScore]),
      block("b3", [text("q3")]),
    ]);

    const result = replay(survey, { q1: "a", q2: "b" }, { q1: 1, q2: 1 });

    expect(result?.variables).toEqual({ score: 2 });
    expect(result?.variableStack.map((entry) => entry.variables)).toEqual([{ score: 0 }, { score: 1 }]);
  });

  test("questions a rule made required on the way", () => {
    const survey = makeSurvey([
      block(
        "b1",
        [text("q1")],
        [
          {
            id: "req",
            conditions: answerEquals("q1", "a"),
            actions: [{ id: "r", objective: "requireAnswer", target: "q3" }],
          },
        ]
      ),
      block("b2", [text("q2")]),
      block("b3", [text("q3")]),
    ]);

    const result = replay(survey, { q1: "a", q2: "b" }, { q1: 1, q2: 1, q3: 1 });

    expect(result?.requiredQuestionIds).toEqual(["q3"]);
    expect(result?.blockId).toBe("b3");
  });
});

describe("a survey that changed between visits", () => {
  test("the answer to a removed question is ignored", () => {
    const result = replay(threeBlocks, { q1: "a", removed: "x" }, { q1: 1, removed: 1 });

    expect(result?.responseData).toEqual({ q1: "a" });
    expect(result?.ttc).toEqual({ q1: 1 });
  });

  test("a new question on a submitted block is where the survey continues", () => {
    const survey = makeSurvey([
      block("b1", [text("q1")]),
      block("b2", [text("q2"), text("new")]),
      block("b3", [text("q3")]),
    ]);

    expect(replay(survey, { q1: "a", q2: "b", q3: "c" }, { q1: 1, q2: 1, q3: 1 })?.blockId).toBe("b2");
  });

  test("a new block on the path is where the survey continues", () => {
    const survey = makeSurvey([
      block("b1", [text("q1")]),
      block("bNew", [text("new")]),
      block("b2", [text("q2")]),
    ]);

    expect(replay(survey, { q1: "a", q2: "b" }, { q1: 1, q2: 1 })?.blockId).toBe("bNew");
  });
});

describe("an answer that no longer fits its question counts as not given", () => {
  test("a chosen option that is gone", () => {
    const survey = makeSurvey([
      block("b1", [single("plan", ["Basic", "Premium"], { required: true })]),
      block("b2", [text("q2")]),
    ]);

    const result = replay(survey, { plan: "Gold" }, { plan: 1 });

    expect(result?.responseData).toEqual({});
    expect(result?.blockId).toBe("b1");
  });

  test("an option that still exists fits, also as free text where the question has Other", () => {
    const survey = makeSurvey([
      block("b1", [single("plan", ["Basic", "Other"], { required: true })]),
      block("b2", [single("size", ["Small"], { required: true })]),
      block("b3", [text("q3")]),
    ]);

    const result = replay(survey, { plan: "Something else", size: "Small" }, { plan: 1, size: 1 });

    expect(result?.responseData).toEqual({ plan: "Something else", size: "Small" });
    expect(result?.blockId).toBe("b3");
  });

  test("a question whose type changed", () => {
    const survey = makeSurvey([
      block("b1", [
        { id: "q1", type: TSurveyElementTypeEnum.NPS, headline: { default: "q1" }, required: true },
      ]),
      block("b2", [text("q2")]),
    ]);

    const result = replay(survey, { q1: "a typed answer" }, { q1: 1 });

    expect(result?.responseData).toEqual({});
    expect(result?.blockId).toBe("b1");
  });

  test("an optional question whose answer no longer fits is passed, as a skipped one", () => {
    const survey = makeSurvey([block("b1", [single("plan", ["Basic"])]), block("b2", [text("q2")])]);

    const result = replay(survey, { plan: "Gold" }, { plan: 1 });

    expect(result?.responseData).toEqual({});
    expect(result?.blockId).toBe("b2");
  });

  test("labels are read in the language the response was started in", () => {
    const survey = makeSurvey(
      [
        block("b1", [
          {
            ...single("plan", ["Basic"], { required: true }),
            choices: [{ id: "basic", label: { default: "Basic", de: "Einfach" } }],
          },
        ]),
        block("b2", [text("q2")]),
      ],
      {
        languages: [
          { language: { code: "en", alias: null }, default: true, enabled: true },
          { language: { code: "de", alias: null }, default: false, enabled: true },
        ],
      }
    );

    const result = replay(survey, { plan: "Einfach" }, { plan: 1 }, { selectedLanguage: "de" });

    expect(result?.blockId).toBe("b2");
  });
});

/** An email embed's new click (ADR 0119): `linkAnswers` are the answers its link brings. */
describe("answers from a new click in the same email", () => {
  test("replace the earlier ones and keep the others, and only what a passed page submits is to be saved", () => {
    const result = replay(
      threeBlocks,
      { q1: "4", q2: "b" },
      { q1: 1000, q2: 5 },
      { linkAnswers: { q1: "2", q3: "c" } }
    );

    expect(result?.blockId).toBe("b3");
    expect(result?.responseData).toEqual({ q1: "2", q2: "b", q3: "c" });
    expect(result?.submittedLinkAnswers).toEqual({ q1: "2" });
    // The last page is the respondent's to submit, or the prefill's, as on a first click.
    expect(result?.openLinkAnswers).toEqual({ q3: "c" });
  });

  test("a page the link answers completely is passed without having been submitted before, with no time", () => {
    const result = replay(threeBlocks, { q1: "a" }, { q1: 1000 }, { linkAnswers: { q2: "b" } });

    expect(result?.blockId).toBe("b3");
    expect(result?.submittedLinkAnswers).toEqual({ q2: "b" });
    expect(result?.ttc).toEqual({ q1: 1000, q2: 0 });
  });

  test("a new answer that leads to another branch opens there and keeps the answers of the old one", () => {
    const survey = makeSurvey([
      block(
        "b1",
        [text("q1")],
        [
          {
            id: "jump",
            conditions: answerEquals("q1", "2"),
            actions: [{ id: "j", objective: "jumpToBlock", target: "b3" }],
          },
        ]
      ),
      block("b2", [text("q2")]),
      block("b3", [text("q3")]),
      block("b4", [text("q4")]),
    ]);

    const result = replay(survey, { q1: "4", q2: "b" }, { q1: 1, q2: 1 }, { linkAnswers: { q1: "2" } });

    expect(result?.blockId).toBe("b3");
    expect(result?.history).toEqual(["b1"]);
    expect(result?.responseData).toEqual({ q1: "2", q2: "b" });
    expect(result?.notShownSteps.flatMap((step) => step.skippedBlockIds)).toEqual([]);
  });

  test("an empty answer replaces too, as a consent dismissed in the email does", () => {
    const consent = { id: "q1", type: TSurveyElementTypeEnum.Consent, headline: { default: "q1" } };
    const survey = makeSurvey([block("b1", [consent]), block("b2", [text("q2")])]);

    const result = replay(survey, { q1: "accepted" }, { q1: 1 }, { linkAnswers: { q1: "" } });

    expect(result?.blockId).toBe("b2");
    expect(result?.submittedLinkAnswers).toEqual({ q1: "" });
  });

  test("a form keeps the fields the link doesn't fill, and stays open for a value a field refuses", () => {
    const form = {
      id: "form",
      type: TSurveyElementTypeEnum.FormFields,
      headline: { default: "form" },
      required: false,
      fields: [
        { id: "name", label: { default: "Name" }, inputType: "text", required: true },
        { id: "mail", label: { default: "Mail" }, inputType: "email", required: true },
      ],
    };
    const survey = makeSurvey([block("b1", [form]), block("b2", [text("q2")])]);
    const earlier = { form: { name: "Kim", mail: "kim@example.com" } };

    const valid = replay(survey, earlier, { form: 1 }, { linkAnswers: { form: { name: "Ada" } } });
    expect(valid?.blockId).toBe("b2");
    expect(valid?.submittedLinkAnswers).toEqual({ form: { name: "Ada", mail: "kim@example.com" } });

    const refused = replay(survey, earlier, { form: 1 }, { linkAnswers: { form: { mail: "nope" } } });
    expect(refused?.blockId).toBe("b1");
    expect(refused?.submittedLinkAnswers).toEqual({});
    expect(refused?.responseData).toEqual({ form: { name: "Kim", mail: "nope" } });
  });
});

describe("the language the survey continues in", () => {
  const survey = makeSurvey([block("b1", [text("q1")])], {
    languages: [
      { language: { code: "en", alias: null }, default: true, enabled: true },
      { language: { code: "de", alias: null }, default: false, enabled: true },
      { language: { code: "fr", alias: null }, default: false, enabled: false },
    ],
  });

  test("the response's language, whatever the link names", () => {
    expect(getContinuedLanguage(survey, "de", "fr")).toBe("de");
  });

  test("the survey's default language is the renderer's default", () => {
    expect(getContinuedLanguage(survey, "en", "de")).toBe("default");
  });

  test("a language the survey no longer offers keeps the page's language", () => {
    expect(getContinuedLanguage(survey, "fr", "de")).toBe("de");
    expect(getContinuedLanguage(survey, null, "de")).toBe("de");
  });
});
