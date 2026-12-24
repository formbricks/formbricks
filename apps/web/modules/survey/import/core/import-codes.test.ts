import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import type { TDraftChoice, TSurveyImportDraftElement } from "./draft";
import {
  type TImportCodeSource,
  answerCodeFromValue,
  applyImportCodes,
  cleanImportCode,
  questionCodeFromLabel,
} from "./import-codes";

describe("cleanImportCode", () => {
  test.each([
    ["Q1a", "q1a"],
    ["Q1.a", "q1_a"],
    ["  Q1 - b  ", "q1_b"],
    ["1. Age", "1_age"],
    ["..Q3..", "q3"],
    ["__proto__", "proto"],
    ["Q1?", "q1?"],
  ])("%s → %s", (label, code) => {
    expect(cleanImportCode(label)).toBe(code);
  });

  test("reads only a hostile label's first 200 characters, so its length costs nothing", () => {
    expect(cleanImportCode(`${"_".repeat(100)}${". -".repeat(100_000)}`)).toBe("");
    expect(cleanImportCode(`${"_".repeat(150)}${"a".repeat(100_000)}`)).toBe("a".repeat(50));
    // Cut before the separators are trimmed: the letter behind them is never reached.
    expect(cleanImportCode(`${"_".repeat(200)}a`)).toBe("");
  });
});

describe("questionCodeFromLabel", () => {
  test.each([
    ["Q1", "q1"],
    ["Q1.a", "q1_a"],
    ["ADM01", "adm01"],
  ])("keeps %s as %s", (label, code) => {
    expect(questionCodeFromLabel(label)).toBe(code);
  });

  test.each(["1. Age", "", "Q1?", "Outcome", "all", "constructor", "toString", "userId", "a".repeat(31)])(
    "refuses %j",
    (label) => {
      expect(questionCodeFromLabel(label)).toBeNull();
    }
  );
});

describe("answerCodeFromValue", () => {
  test.each([
    ["1", "1"],
    ["99", "99"],
    ["A", "a"],
    ["Very satisfied", "very_satisfied"],
  ])("keeps %s as %s", (value, code) => {
    expect(answerCodeFromValue(value)).toBe(code);
  });

  test.each(["-99", " - 1", "--1", "-.5", "- - 3", "", "a?", "to", "1".repeat(21)])("refuses %j", (value) => {
    expect(answerCodeFromValue(value)).toBeNull();
  });
});

const choice = (id: string): TDraftChoice => ({ id, label: { "en-US": id } });

const openText = (id: string): TSurveyImportDraftElement => ({
  id,
  headline: { "en-US": `Question ${id}` },
  required: false,
  isDraft: true,
  type: "openText",
  inputType: "text",
  longAnswer: false,
  charLimit: { enabled: false },
});

const multi = (id: string, choiceIds: string[]): TSurveyImportDraftElement => ({
  id,
  headline: { "en-US": `Question ${id}` },
  required: false,
  isDraft: true,
  type: "multipleChoiceMulti",
  choices: choiceIds.map(choice),
  shuffleOption: "none",
  displayType: "list",
});

const source = (
  ref: string,
  label: string | null,
  answerCodes: Record<string, string> = {}
): TImportCodeSource => ({
  questionRef: ref,
  questionTag: label ?? ref,
  label,
  answerCodes: new Map(Object.entries(answerCodes)),
});

const apply = (
  elements: TSurveyImportDraftElement[],
  sources: Record<string, TImportCodeSource>,
  embeddedDataNames: string[] = []
) =>
  applyImportCodes([{ id: "b1", name: "Block 1", elements }], {
    embeddedDataNames,
    sources: new Map(Object.entries(sources)),
  });

const codes = (blocks: { elements: TSurveyImportDraftElement[] }[]) =>
  blocks.flatMap((block) => block.elements.map((element) => element.code));

describe("applyImportCodes", () => {
  test("keeps the file's codes, fills the rest, and writes no line when everything was kept", () => {
    const { blocks, issues } = apply([openText("e1"), multi("e2", ["c1", "c2", "c3"]), openText("e3")], {
      e1: source("R1", "Q1a"),
      e2: source("R2", "Q2", { c1: "1", c3: "A" }),
      e3: source("R3", null),
    });

    expect(codes(blocks)).toEqual(["q1a", "q2", "q3"]);
    const choices = (blocks[0].elements[1] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["1", "2", "a"]);
    expect(issues).toEqual([]);
  });

  test("the second of two questions with the same label falls back and is reported", () => {
    const { blocks, issues } = apply([openText("e1"), openText("e2")], {
      e1: source("R1", "Q1"),
      e2: source("R2", "q1"),
    });

    expect(codes(blocks)).toEqual(["q1", "q2"]);
    expect(issues).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: "q1",
        questionRef: "R2",
        params: { label: "q1", code: "q2", cause: "taken" },
      },
    ]);
  });

  test("an invalid label falls back to the next q<n> and is reported; no label, no line", () => {
    const { blocks, issues } = apply([openText("e1"), openText("e2"), openText("e3")], {
      e1: source("R1", "Q8"),
      e2: source("R2", "1. Age"),
      e3: source("R3", null),
    });

    expect(codes(blocks)).toEqual(["q8", "q9", "q10"]);
    expect(issues.map((issue) => issue.params)).toEqual([{ label: "1. Age", code: "q9", cause: "invalid" }]);
  });

  test("two or more invalid labels read as one line; a taken label and option codes keep their own", () => {
    const { blocks, issues } = apply([openText("e1"), multi("e2", ["c1"]), openText("e3"), openText("e4")], {
      e1: source("R1", "01"),
      e2: source("R2", "02", { c1: "-1" }),
      e3: source("R3", "Q1"),
      e4: source("R4", "q1"),
    });

    expect(codes(blocks)).toEqual(["q2", "q3", "q1", "q4"]);
    expect(issues).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        params: { cause: "invalid", count: 2, label: "01", code: "q2" },
      },
      expect.objectContaining({ questionRef: "R2", params: { values: "-1", codes: "1" } }),
      expect.objectContaining({ questionRef: "R4", params: { label: "q1", code: "q4", cause: "taken" } }),
    ]);
  });

  test("a label equal to an Embedded Data name, or to another question's id, falls back", () => {
    const { blocks, issues } = apply(
      [openText("e1"), openText("Legacy"), openText("e3")],
      { e1: source("R1", "Region"), e3: source("R3", "legacy") },
      ["region"]
    );

    expect(codes(blocks)).toEqual(["q1", "q2", "q3"]);
    expect(issues.map((issue) => issue.params?.cause)).toEqual(["taken", "taken"]);
  });

  test("an invalid or repeated option code leaves the option to the next free number, reported", () => {
    const { blocks, issues } = apply([multi("e1", ["c1", "c2", "c3", "other"])], {
      e1: source("R1", "Q1", { c1: "1", c2: "-99", c3: "1", other: "99" }),
    });

    const choices = (blocks[0].elements[0] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["1", "100", "101", "99"]);
    expect(issues).toEqual([
      expect.objectContaining({ questionRef: "R1", params: { values: "-99, 1", codes: "100, 101" } }),
    ]);
  });

  test("an option code equal to Other's code plus _text falls back: the export would name both alike", () => {
    const { blocks, issues } = apply([multi("e1", ["c1", "c2", "other"])], {
      e1: source("R1", "Q1", { c1: "1_text", c2: "2", other: "1" }),
    });

    const choices = (blocks[0].elements[0] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["3", "2", "1"]);
    expect(issues).toEqual([
      expect.objectContaining({ questionRef: "R1", params: { values: "1_text", codes: "3" } }),
    ]);
  });

  test("an uncoded Other whose default makes an option's code its text column: the option falls back", () => {
    const { blocks, issues } = apply([multi("e1", ["c1", "other"])], {
      e1: source("R1", "Q1", { c1: "1_text" }),
    });

    const choices = (blocks[0].elements[0] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["2", "1"]);
    expect(issues).toEqual([
      expect.objectContaining({ questionRef: "R1", params: { values: "1_text", codes: "2" } }),
    ]);
  });

  test("a single select keeps an option code equal to Other's code plus _text: it exports no column per option", () => {
    const single = {
      ...multi("e1", ["c1", "other"]),
      type: "multipleChoiceSingle",
    } as TSurveyImportDraftElement;
    const { blocks, issues } = apply([single], { e1: source("R1", "Q1", { c1: "1_text", other: "1" }) });

    const choices = (blocks[0].elements[0] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["1_text", "1"]);
    expect(issues).toEqual([]);
  });

  test("the final gate drops a file code the survey's code checks refuse, refills it and reports it", () => {
    // q2's options make export columns q2_1 and q2_2: a later question labelled Q2_1 would repeat one.
    const { blocks, issues } = apply([multi("e1", ["c1", "c2"]), openText("e2")], {
      e1: source("R1", "Q2", { c1: "1", c2: "2" }),
      e2: source("R2", "Q2_1"),
    });

    expect(codes(blocks)).toEqual(["q2", "q3"]);
    expect(validateSurveyCodes({ blocks })).toEqual([]);
    expect(issues).toEqual([
      expect.objectContaining({ questionRef: "R2", params: { label: "Q2_1", code: "q3", cause: "taken" } }),
    ]);
  });

  test("a default code whose export column a file code takes: the file's code on the other question goes", () => {
    // q3 is a single select with an Other, so its export has a q3_text column: the file's label q3_text
    // on the question before it gives way, not the default.
    const single: TSurveyImportDraftElement = {
      id: "e3",
      headline: { "en-US": "Age" },
      required: false,
      isDraft: true,
      type: "multipleChoiceSingle",
      choices: [choice("c1"), choice("other")],
      shuffleOption: "none",
      displayType: "list",
    };
    const { blocks, issues } = apply([openText("e1"), openText("e2"), single], {
      e1: source("R1", "Q2"),
      e2: source("R2", "q3_text"),
      e3: source("R3", "1. Age"),
    });

    expect(codes(blocks)).toEqual(["q2", "q4", "q3"]);
    expect(validateSurveyCodes({ blocks })).toEqual([]);
    expect(issues.map((issue) => [issue.questionRef, issue.params])).toEqual([
      ["R2", { label: "q3_text", code: "q4", cause: "taken" }],
      ["R3", { label: "1. Age", code: "q3", cause: "invalid" }],
    ]);
  });

  test("an untagged multi select's default code and recodes making a column a file label took", () => {
    const { blocks, issues } = apply([openText("e1"), openText("e2"), multi("e3", ["c1", "c2"])], {
      e1: source("R1", "Q2"),
      e2: source("R2", "Q3_1"),
      e3: source("R3", null, { c1: "1", c2: "2" }),
    });

    expect(codes(blocks)).toEqual(["q2", "q4", "q3"]);
    const choices = (blocks[0].elements[2] as { choices: TDraftChoice[] }).choices;
    expect(choices.map((option) => option.code)).toEqual(["1", "2"]);
    expect(validateSurveyCodes({ blocks })).toEqual([]);
    expect(issues.map((issue) => [issue.questionRef, issue.params])).toEqual([
      ["R2", { label: "Q3_1", code: "q4", cause: "taken" }],
    ]);
  });

  test("a CTA gets no code and no line", () => {
    const cta: TSurveyImportDraftElement = {
      id: "e1",
      headline: { "en-US": "Hello" },
      required: false,
      isDraft: true,
      type: "cta",
      buttonExternal: false,
    };
    const { blocks, issues } = apply([cta], { e1: source("R1", "1. Intro") });

    expect(codes(blocks)).toEqual([undefined]);
    expect(issues).toEqual([]);
  });
});
