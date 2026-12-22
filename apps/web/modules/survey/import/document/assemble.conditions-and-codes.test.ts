import {
  type TChoice,
  type TCondition,
  assemble,
  blockOf,
  choiceId,
  conditionsOf,
  elementByCode,
  elementsOf,
  entry,
  logicIssues,
  option,
  rule,
  yesNo,
} from "./__mocks__/assemble-fixtures";
import { describe, expect, test } from "vitest";
import { checkImportDraft } from "../core/final-gate";
import { SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION } from "../limits";

/** Where a logic action jumps, or `undefined` for an action that does not jump. */
const jumpTarget = (action: { objective: string; target?: string }): string | undefined =>
  action.objective === "jumpToBlock" ? action.target : undefined;

describe("assembleDocumentDraft: questions asked only if", () => {
  const showIf = (question: string, values: string[]) => [rule({ kind: "showIf", question, values })];

  test("a conditional question is reached through the block before it, past it when the condition fails", async () => {
    const { document, issues } = await assemble([
      yesNo("R2", "Q1"),
      entry("R3", { label: "Q2", rules: showIf("Q1", ["Yes"]), notes: ["Ask if Q1 is Yes."] }),
      entry("R4", { label: "Q3" }),
    ]);

    const gated = blockOf(document, "Q2");
    const before = document.blocks[gated.index - 1];
    expect(gated.block.elements).toHaveLength(1);
    expect(before.logic?.map(conditionsOf(document))).toEqual([
      [["q1", "equals", choiceId(document, "Q1", "Yes")]],
    ]);
    expect(before.logic?.[0].actions[0]).toMatchObject({ target: gated.block.id });
    expect(before.logicFallback).toBe(blockOf(document, "Q3").block.id);
    expect(issues).toContainEqual({
      code: "logic_imported",
      severity: "warning",
      questionTag: "Q2",
      questionRef: "R3",
      params: { description: "Ask if Q1 is Yes." },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a run of conditional questions is routed from the block before it, each with fresh condition ids", async () => {
    const { document, issues } = await assemble([
      yesNo("R2", "Q1"),
      entry("R3", { label: "Q2", rules: showIf("Q1", ["Yes"]) }),
      yesNo("R4", "Q3", { rules: showIf("Q1", ["No"]) }),
      // Reads Q3, which is inside the run: the block before the run cannot read it yet.
      entry("R5", { label: "Q4", rules: [...showIf("Q1", ["Yes"]), ...showIf("Q3", ["Yes"])] }),
      entry("R6", { label: "Q5" }),
    ]);

    const before = document.blocks[0];
    const run = ["Q2", "Q3", "Q4"].map((id) => blockOf(document, id).block.id);
    expect(before.logic?.map((logic) => jumpTarget(logic.actions[0]))).toEqual(run);
    expect(before.logicFallback).toBe(blockOf(document, "Q5").block.id);
    // Each block of the run goes on to the next whose condition holds, else past the run.
    expect(blockOf(document, "Q2").block.logic?.map((logic) => jumpTarget(logic.actions[0]))).toEqual(
      run.slice(1)
    );
    expect(logicIssues(issues).sort((a, b) => a.join().localeCompare(b.join()))).toEqual(
      [
        ["Q2", "logic_imported"],
        ["Q3", "logic_imported"],
        ["Q4", "logic_imported"],
        ["Q4", "logic_not_imported"],
      ].sort((a, b) => a.join().localeCompare(b.join()))
    );
    const ids = document.blocks.flatMap((block) =>
      (block.logic ?? []).flatMap((logic) => {
        const group = logic.conditions as TCondition;
        return [group.id, ...(group.conditions ?? []).map((condition) => condition.id)];
      })
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a conditional question that ends the survey falls through to the ending", async () => {
    const { document } = await assemble([
      yesNo("R2", "Q1"),
      entry("R3", { label: "Q2", rules: showIf("Q1", ["Yes"]) }),
    ]);

    expect(document.blocks[0].logicFallback).toBe(document.endings[0].id);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a condition on a later question is reported, not imported", async () => {
    const { document, issues } = await assemble([
      entry("R2", { label: "Q1", rules: showIf("Q2", ["Yes"]) }),
      yesNo("R3", "Q2"),
    ]);

    expect(document.blocks.every((block) => block.logic === undefined)).toBe(true);
    expect(logicIssues(issues)).toEqual([["Q1", "logic_not_imported"]]);
  });
});

describe("options the import's per-question cap leaves out", () => {
  test("are reported, so the draft does not lose them without a line", async () => {
    const options = Array.from({ length: SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION + 2 }, (_, index) =>
      option(`Option ${index + 1}`)
    );

    const { document, issues } = await assemble([entry("R1", { kind: "multipleChoiceMulti", options })]);

    expect((elementsOf(document)[0] as unknown as { choices: unknown[] }).choices).toHaveLength(
      SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION
    );
    expect(issues).toContainEqual({
      code: "options_left_out",
      severity: "warning",
      questionTag: "R1",
      questionRef: "R1",
      params: { count: 2, options: "Option 201, Option 202" },
    });
  });
});

describe("assembleDocumentDraft: codes from the file (ENG-8078)", () => {
  const notKept = (issues: { code: string }[]) => issues.filter((issue) => issue.code === "code_not_kept");

  test("an option's code (`1 = Very satisfied`) becomes its answer code, and routing still reads it", async () => {
    const { document, issues } = await assemble([
      entry("R2", {
        kind: "multipleChoiceSingle",
        label: "SAT 1",
        options: [
          option("Very satisfied", { code: "1" }),
          option("Not satisfied", { code: "2" }),
          option("Other", { code: "99", isOther: true }),
        ],
      }),
      entry("R3", { label: "Q2", rules: [rule({ question: "sat 1", values: ["2"], target: "Q4" })] }),
      entry("R4", { label: "Q3" }),
      entry("R5", { label: "Q4" }),
    ]);

    const sat = elementByCode(document, "sat_1");
    expect((sat.choices as TChoice[]).map((choice) => [choice.label["en-US"], choice.code])).toEqual([
      ["Very satisfied", "1"],
      ["Not satisfied", "2"],
      ["Other", "99"],
    ]);
    expect(conditionsOf(document)(blockOf(document, "Q2").block.logic![0])).toEqual([
      ["sat_1", "equals", choiceId(document, "sat_1", "Not satisfied")],
    ]);
    expect(logicIssues(issues)).toEqual([["Q2", "logic_imported"]]);
    expect(notKept(issues)).toEqual([]);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("letter codes are lowercased, a matrix's columns take theirs and its rows keep the defaults", async () => {
    const { document } = await assemble([
      yesNo("R2", "Q1", { options: [option("Yes", { code: "A" }), option("No", { code: "B" })] }),
      entry("R3", {
        kind: "matrix",
        label: "Q2",
        options: [option("Staff", { code: "S" }), option("Shop", { code: "T" })],
        columns: [option("Good", { code: "5" }), option("Poor", { code: "1" })],
      }),
    ]);

    expect((elementByCode(document, "Q1").choices as TChoice[]).map((choice) => choice.code)).toEqual([
      "a",
      "b",
    ]);
    const matrix = elementByCode(document, "Q2");
    expect((matrix.rows as TChoice[]).map((row) => row.code)).toEqual(["1", "2"]);
    expect((matrix.columns as TChoice[]).map((column) => column.code)).toEqual(["5", "1"]);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a label that is no valid code falls back and is reported; an option code too, by its value", async () => {
    const { document, issues } = await assemble([
      entry("R2", { label: "Q1" }),
      entry("R3", {
        kind: "multipleChoiceSingle",
        label: "1. Age",
        options: [option("Under 18", { code: "1" }), option("Refused", { code: "-9" })],
      }),
      entry("R4"),
    ]);

    expect(elementsOf(document).map((element) => element.code)).toEqual(["q1", "q2", "q3"]);
    expect(notKept(issues)).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: "1. Age",
        questionRef: "R3",
        params: { label: "1. Age", code: "q2", cause: "invalid", values: "-9", codes: "2" },
      },
    ]);
    expect(checkImportDraft(document)).toEqual([]);
  });
});
