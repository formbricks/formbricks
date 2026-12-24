import { describe, expect, test } from "vitest";
import { TCodeIssue, validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { getPublishedLockViolations } from "@formbricks/types/surveys/published-lock";
import { TSurvey } from "@formbricks/types/surveys/types";
import en from "@/locales/en-US.json";
import {
  describeCodeIssue,
  describeCodeIssueAtPath,
  describeLockRefusal,
  describeQuestionCodeClash,
  getCodeClashLabel,
} from "./code-messages";

/** A `t` backed by the real en-US strings, so a test reads what the editor shows. */
const t = ((key: string, values?: Record<string, string | number>) => {
  const text = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en);
  if (typeof text !== "string") throw new Error(`Missing en-US key ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? `{${name}}`));
}) as unknown as Parameters<typeof describeCodeIssue>[2];

const element = (id: string, code: string | undefined, choiceCodes: string[] = []) => ({
  id,
  type: "multipleChoiceSingle",
  code,
  choices: choiceCodes.map((c, i) => ({ id: `${id}-c${i}`, code: c })),
});

const issuesOf = (elements: ReturnType<typeof element>[], embeddedDataNames: string[] = []): TCodeIssue[] =>
  validateSurveyCodes({ blocks: [{ elements }], embeddedDataNames });

const questionMessage = (code: string, clashLabel?: string) => {
  const [issue] = issuesOf([element("a", code)]);
  return describeCodeIssue(issue, "question", t, clashLabel);
};
const answerMessage = (code: string, clashLabel?: string) => {
  const issues = issuesOf([element("a", "q1", ["1", code])]);
  return describeCodeIssue(issues[0], "answer", t, clashLabel);
};

describe("describeCodeIssue for a question code", () => {
  test("rejects an unknown code issue instead of hiding a validation failure", () => {
    const [issue] = issuesOf([element("a", "Bad")]);
    const kind = "unsupported" as TCodeIssue["kind"];
    expect(() => describeCodeIssue({ ...issue, kind }, "question", t)).toThrow("Unhandled code issue");
  });

  test.each([
    ["Hello", "Start with a lowercase letter"],
    ["1abc", "Start with a lowercase letter"],
    ["_a", "Start with a lowercase letter"],
    ["my code", "Use only lowercase letters, digits and underscores"],
    ["a-b", "Use only lowercase letters, digits and underscores"],
    ["aB", "Use only lowercase letters, digits and underscores"],
    ["a__b", "Can't contain two underscores in a row"],
    ["hello_", "Can't end with an underscore"],
    ["a".repeat(31), "Use at most 30 characters"],
    ["all", "all is reserved in SPSS. Choose another code."],
    ["outcome", "outcome is the name of an export column. Choose another code."],
  ])("%s: %s", (code, message) => {
    expect(questionMessage(code)).toBe(message);
  });

  test("a duplicate names the question that has the code", () => {
    const issues = issuesOf([element("a", "q1"), element("b", "q1")]);
    expect(describeCodeIssue(issues[0], "question", t, "How are you? in Block 1")).toBe(
      "q1 is already used by How are you? in Block 1"
    );
  });

  test("a code that would repeat an export column of another question names that question", () => {
    const multi = { ...element("a", "q2", ["1"]), type: "multipleChoiceMulti" };
    const issues = issuesOf([multi, element("b", "q2_1")]);
    expect(describeCodeIssue(issues[0], "question", t, "Pick some in Block 1")).toBe(
      "q2_1 is already used by Pick some in Block 1"
    );
  });

  test("a code equal to an Embedded Data field names the field", () => {
    const issues = issuesOf([element("a", "region")], ["region"]);
    expect(describeCodeIssue(issues[0], "question", t)).toBe(
      "region is already used by the Embedded Data field region"
    );
  });

  test("a code equal to another question's ID names that question", () => {
    const issues = issuesOf([element("abc", "q1"), element("b", "abc")]);
    expect(describeCodeIssue(issues[0], "question", t)).toBe("abc is already used as the Question ID of abc");
    expect(describeCodeIssue(issues[0], "question", t, "q1f (“How often do you…”)")).toBe(
      "abc is already used as the Question ID of q1f (“How often do you…”)"
    );
  });
});

describe("describeCodeIssue for an answer code", () => {
  test.each([
    ["_1", "Can't start with an underscore"],
    ["A", "Use only lowercase letters, digits and underscores"],
    ["1__2", "Can't contain two underscores in a row"],
    ["1_", "Can't end with an underscore"],
    ["1".repeat(21), "Use at most 20 characters"],
    ["to", "to is reserved in SPSS. Choose another code."],
  ])("%s: %s", (code, message) => {
    expect(answerMessage(code)).toBe(message);
  });

  test("a duplicate names the answer that has the code", () => {
    const issues = issuesOf([element("a", "q1", ["1", "1"])]);
    expect(describeCodeIssue(issues[0], "answer", t, "Hip Hop")).toBe("1 is already used by Hip Hop");
  });
});

describe("getCodeClashLabel", () => {
  const survey = {
    blocks: [
      {
        id: "b1",
        name: "Intro",
        elements: [
          { id: "a", type: "matrix", code: "q1", headline: { default: "<p>Rate these</p>" }, rows: [] },
          {
            id: "b",
            type: "multipleChoiceSingle",
            code: "q2",
            headline: { default: "Pick" },
            choices: [
              { id: "c0", label: { default: "Yes" }, code: "1" },
              { id: "c1", label: { default: "No" }, code: "1" },
            ],
          },
        ],
      },
    ],
  } as unknown as TSurvey;
  const issues = validateSurveyCodes({
    blocks: [...survey.blocks, { elements: [{ id: "z", type: "openText", code: "q1" }] }] as unknown[],
  });

  test("names the question and its block", () => {
    const issue = issues.find((candidate) => candidate.kind === "duplicate_question_code")!;
    expect(getCodeClashLabel(survey, issue, t)).toBe("“Rate these” in Intro");
  });

  test("names a question without text by its type, not its ID", () => {
    const untitled = {
      blocks: [
        { id: "b1", name: "Block 1", elements: [{ id: "z", type: "openText", code: "q1" }] },
        {
          id: "b3",
          name: "Block 3",
          elements: [
            { id: "ciaxsa2hcnhtb16r9z2i4rmw", type: "multipleChoiceMulti", code: "q3", headline: {} },
            { id: "y", type: "openText", code: "q3", headline: { default: "Why?" } },
          ],
        },
      ],
    } as unknown as TSurvey;
    const [issue] = validateSurveyCodes({ blocks: untitled.blocks });
    expect(getCodeClashLabel(untitled, issue, t)).toBe("an untitled Multi-Select in Block 3");
  });

  test("names the question whose ID a code equals by its code and the start of its text", () => {
    const older = {
      blocks: [
        {
          id: "b1",
          name: "Block 1",
          elements: [
            {
              id: "Q1F",
              type: "openText",
              code: "q1f",
              headline: { default: "<p>How often do you visit our store?</p>" },
            },
            { id: "Q2", type: "openText", headline: {} },
          ],
        },
      ],
    } as unknown as TSurvey;
    const issue: TCodeIssue = {
      kind: "clashes_question_id",
      path: ["blocks", 0, "elements", 1, "code"],
      value: "q1f",
      clashesWith: "Q1F",
      message: "",
    };
    expect(getCodeClashLabel(older, issue, t)).toBe("q1f (“How often do you visit o…”)");
    expect(getCodeClashLabel(older, { ...issue, clashesWith: "Q2" }, t)).toBe("Q2");
  });

  test("names the answer by its label", () => {
    const issue = issues.find((candidate) => candidate.kind === "duplicate_answer_code")!;
    expect(getCodeClashLabel(survey, issue, t)).toBe("Yes");
  });
});

const surveyOf = (elements: Record<string, unknown>[], status = "inProgress") =>
  ({ status, blocks: [{ id: "b1", name: "Block 1", elements }] }) as unknown as TSurvey;

describe("describeCodeIssueAtPath", () => {
  test("says what the code error is at the path the schema reported, with the question it clashes with", () => {
    const survey = surveyOf([
      { ...element("a", "q1"), headline: { default: "How are you?" } },
      element("b", "q1"),
    ]);
    expect(describeCodeIssueAtPath(survey, ["blocks", 0, "elements", 1, "code"], t)).toBe(
      "q1 is already used by “How are you?” in Block 1"
    );
  });

  test("names a clashing question without a headline by its type, not its ID", () => {
    const survey = surveyOf([
      { ...element("ciaxsa2hcnhtb16r9z2i4rmw", "q1"), type: "multipleChoiceMulti", headline: {} },
      { ...element("b", "q1"), headline: { default: "How are you?" } },
    ]);
    expect(describeCodeIssueAtPath(survey, ["blocks", 0, "elements", 1, "code"], t)).toBe(
      "q1 is already used by an untitled Multi-Select in Block 1"
    );
  });

  test("reads an answer code at its option, and nothing for a path that is not a code", () => {
    const survey = surveyOf([element("a", "q1", ["1", "1"])]);
    expect(describeCodeIssueAtPath(survey, ["blocks", 0, "elements", 0, "choices", 1, "code"], t)).toContain(
      "is already used by"
    );
    expect(describeCodeIssueAtPath(survey, ["blocks", 0, "elements", 0, "headline"], t)).toBeUndefined();
  });
});

describe("describeQuestionCodeClash", () => {
  const survey = surveyOf([
    { ...element("a", "q1"), headline: { default: "<p>How are you?</p>" } },
    { ...element("b", "q2"), headline: { default: "" } },
  ]);

  test("names the question whose code it is, as the Recode section does, whatever the case typed", () => {
    expect(describeQuestionCodeClash(survey, "Q1", t)).toBe(
      "q1 is already used by “How are you?” in Block 1"
    );
  });

  test("names a question without a headline by its type, and says nothing for a free name", () => {
    expect(describeQuestionCodeClash(survey, "q2", t)).toBe(
      "q2 is already used by an untitled Single-Select in Block 1"
    );
    expect(describeQuestionCodeClash(survey, "region", t)).toBeUndefined();
  });
});

describe("describeLockRefusal", () => {
  test("names the questions by headline and groups them under the translated explanation", () => {
    const stored = surveyOf([
      { ...element("a", "q1", ["1"]), headline: { default: "How are you?" } },
      { ...element("b", "q2"), headline: { default: "Why?" } },
    ]);
    const next = surveyOf([
      { ...element("a", "q9", ["1"]), headline: { default: "How are you?" } },
      { ...element("b", "q8"), headline: { default: "Why?" } },
    ]);
    const message = describeLockRefusal(getPublishedLockViolations(stored, next), next, t);
    expect(message).toBe(`How are you?, Why?: ${en.workspace.surveys.edit.lock_explanation_code}`);
    // No internal IDs reach the author.
    expect(message).not.toContain("blocks");
  });

  test("a reused text and the option that has or had it are named: the one place an earlier text shows in the editor (ADR 0069)", () => {
    const options = (second: Record<string, unknown>) => [
      {
        ...element("a", "q1"),
        headline: { default: "Fruit?" },
        choices: [
          { id: "apple", code: "1", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
          second,
        ],
      },
    ];
    const stored = surveyOf(options({ id: "banana", code: "2", label: { default: "Banana" } }));
    const next = surveyOf(options({ id: "banana", code: "2", label: { default: "Pear" } }));

    const violations = getPublishedLockViolations(stored, next, {
      unlockedOptionTexts: [{ elementId: "a", list: "choices", optionId: "banana", language: "default" }],
    });

    expect(describeLockRefusal(violations, next, t)).toBe(
      "Fruit?: “Pear” is or was the text of the option “Apple” in this question. Answers given with it would match both options, so choose a different text."
    );
  });
  test("an unlocked text left empty asks for the text, not for another unlock", () => {
    const options = (label: Record<string, string>) => [
      {
        ...element("a", "q1"),
        headline: { default: "Fruit?" },
        choices: [{ id: "apple", code: "1", label }],
      },
    ];
    const stored = surveyOf(options({ default: "Apple", de: "Apfel" }));
    const next = surveyOf(options({ default: "Apple", de: "" }));

    const violations = getPublishedLockViolations(stored, next, {
      unlockedOptionTexts: [{ elementId: "a", list: "choices", optionId: "apple", language: "de" }],
    });

    expect(describeLockRefusal(violations, next, t)).toBe(
      `Fruit?: ${en.workspace.surveys.edit.lock_explanation_option_text_emptied}`
    );
  });
});
