import {
  BILINGUAL,
  assemble,
  blockOf,
  choiceId,
  conditionsOf,
  elementsOf,
  entry,
  issueCodes,
  languagesOf,
  logicIssues,
  rule,
  text,
  yesNo,
} from "./__mocks__/assemble-fixtures";
import { describe, expect, test } from "vitest";
import { checkImportDraft } from "../core/final-gate";
import type { TDocumentPlannedEntry } from "./plan-checks";
import type { TDocumentPlanRule } from "./plan-schema";

describe("assembleDocumentDraft: welcome and endings", () => {
  test("an introduction becomes the welcome card and closing texts the endings, in every language", async () => {
    const { document, issues } = await assemble(
      [
        entry("R1", {
          kind: "welcome",
          headline: text("Welcome", "Willkommen"),
          subheader: text("Hi", "Hallo"),
        }),
        entry("R2", { headline: text("How are you?", "Wie geht's?") }),
        entry("R3", {
          kind: "ending",
          headline: text("Thank you!", "Danke!"),
          subheader: text("Bye", "Tschüss"),
        }),
      ],
      { languages: BILINGUAL }
    );

    expect(document.welcomeCard).toEqual({
      enabled: true,
      headline: { "en-US": "Welcome", "de-DE": "Willkommen" },
      subheader: { "en-US": "Hi", "de-DE": "Hallo" },
    });
    expect(elementsOf(document)).toHaveLength(1);
    expect(document.endings).toEqual([
      {
        id: expect.any(String),
        type: "endScreen",
        headline: { "en-US": "Thank you!", "de-DE": "Danke!" },
        subheader: { "en-US": "Bye", "de-DE": "Tschüss" },
      },
    ]);
    expect(issueCodes(issues)).not.toContain("ending_added");
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a file with no closing text gets the editor's default ending in each language, reported", async () => {
    const { document, issues } = await assemble(
      [entry("R2", { headline: text("How are you?", "Wie geht's?") })],
      {
        languages: BILINGUAL,
      }
    );

    expect(document).not.toHaveProperty("welcomeCard");
    expect(document.endings).toHaveLength(1);
    const [ending] = document.endings as {
      headline: Record<string, string>;
      subheader: Record<string, string>;
    }[];
    expect(ending.headline["en-US"]).not.toBe("");
    expect(ending.headline["de-DE"]).not.toBe("");
    expect(ending.headline["de-DE"]).not.toBe(ending.headline["en-US"]);
    expect(issues).toContainEqual({ code: "ending_added", severity: "info", params: { subject: "ending" } });
  });

  test("a default ending has no text in a language Formbricks has no strings for", async () => {
    const { document } = await assemble(
      [
        entry("R2", {
          headline: new Map([
            ["en-US", "Hi"],
            ["tlh", "nuqneH"],
          ]),
        }),
      ],
      {
        languages: languagesOf("en-US", "tlh"),
      }
    );

    const [ending] = document.endings as { headline: Record<string, string> }[];
    expect(ending.headline.tlh).toBe("");
    expect(ending.headline["en-US"]).not.toBe("");
  });
});

describe("assembleDocumentDraft: blocks", () => {
  test("consecutive questions of one section share a block named after it; others are blocks of their own", async () => {
    const { document } = await assemble([
      entry("R2", { label: "A1", section: "About you" }),
      entry("R3", { label: "A2", section: "About you" }),
      entry("R4", { label: "B1" }),
      entry("R5", { label: "B2" }),
      entry("R6", { label: "C1", section: "Visit" }),
    ]);

    expect(
      document.blocks.map((block) => [block.name, block.elements.map((element) => element.code)])
    ).toEqual([
      ["About you", ["a1", "a2"]],
      ["Block 2", ["b1"]],
      ["Block 3", ["b2"]],
      ["Visit", ["c1"]],
    ]);
  });

  test("a section split by routing keeps its name on every part, numbered", async () => {
    const { document } = await assemble([
      yesNo("R2", "J1", { section: "Journey" }),
      entry("R3", {
        label: "J2",
        section: "Journey",
        rules: [rule({ kind: "showIf", question: "J1", values: ["Yes"] })],
      }),
      entry("R4", { label: "J3", section: "Journey" }),
    ]);

    expect(document.blocks.map((block) => block.name)).toEqual(["Journey", "Journey (2)", "Journey (3)"]);
  });
});

describe("assembleDocumentDraft: an ID two questions share", () => {
  test("routes no rule by it, and reports the rule as not imported", async () => {
    const { document, issues } = await assemble([
      entry("R2", { label: "Q1" }),
      entry("R3", {
        label: "Q2",
        rules: [rule({ question: "Q2", operator: "isSubmitted", values: [], target: "Q4" })],
        notes: ["If answered, go to Q4."],
      }),
      // Q2 again: which question "Q2" names is unclear, so the rule reads neither.
      entry("R4", { label: "Q2" }),
      entry("R5", { label: "Q4" }),
    ]);

    expect(document.blocks.flatMap((block) => block.logic ?? [])).toEqual([]);
    expect(issues).toContainEqual(expect.objectContaining({ code: "logic_not_imported", questionRef: "R3" }));
  });
});

describe("assembleDocumentDraft: skips", () => {
  const skipping = (sourceFields: Partial<TDocumentPlannedEntry>, skip: Partial<TDocumentPlanRule>) => [
    entry("R2", { label: "Q1", ...sourceFields }),
    entry("R3", {
      label: "Q2",
      rules: [rule({ question: "Q1", target: "Q4", ...skip })],
      notes: ["If No, go to Q4."],
    }),
    entry("R4", { label: "Q3" }),
    entry("R5", { label: "Q4" }),
  ];

  test("a jump becomes logic on its question's block, to the target's block, reported for checking", async () => {
    const { document, issues, ruleOwners } = await assemble(
      skipping(yesNo("R2", "Q1"), { values: ["No"] }) // by the option's text
    );

    const source = blockOf(document, "Q2");
    const target = blockOf(document, "Q4");
    expect(source.block.logic).toHaveLength(1);
    // The rule is Q2's: it goes with Q2 if the draft must be cut.
    expect(ruleOwners?.get(source.block.logic![0].id)).toEqual(["R3"]);
    expect(conditionsOf(document)(source.block.logic![0])).toEqual([
      ["q1", "equals", choiceId(document, "Q1", "No")],
    ]);
    expect(source.block.logic![0].actions).toEqual([
      { id: expect.any(String), objective: "jumpToBlock", target: target.block.id },
    ]);
    // The question jumped to starts its own block, so the jump skips only what lies between.
    expect(target.block.elements.map((element) => element.code)).toEqual(["q4"]);
    expect(issues).toContainEqual({
      code: "logic_imported",
      severity: "warning",
      questionTag: "Q2",
      questionRef: "R3",
      params: { description: "If No, go to Q4." },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test.each([
    ["equals, by code", "multipleChoiceSingle", "equals", ["2"], [["q1", "equals", ["No"]]]],
    [
      "isAnyOf, by code and text",
      "multipleChoiceSingle",
      "isAnyOf",
      ["1", "no"],
      [["q1", "equalsOneOf", ["Yes", "No"]]],
    ],
    ["doesNotEqual one", "multipleChoiceSingle", "doesNotEqual", ["Yes"], [["q1", "doesNotEqual", ["Yes"]]]],
    ["multi equals", "multipleChoiceMulti", "equals", ["Yes"], [["q1", "includesOneOf", ["Yes"]]]],
    [
      "multi isAnyOf",
      "multipleChoiceMulti",
      "isAnyOf",
      ["Yes", "No"],
      [["q1", "includesOneOf", ["Yes", "No"]]],
    ],
    [
      "multi doesNotEqual",
      "multipleChoiceMulti",
      "doesNotEqual",
      ["No"],
      [["q1", "doesNotIncludeOneOf", ["No"]]],
    ],
  ] as const)(
    "a choice condition (%s) names the question's choices",
    async (_name, kind, operator, values, expected) => {
      const { document, issues } = await assemble(
        skipping(yesNo("R2", "Q1", { kind }), { operator, values: [...values] })
      );

      const ids = (labels: readonly string[]) => labels.map((label) => choiceId(document, "Q1", label));
      const [[element, op, labels]] = expected;
      const value = op === "equals" || op === "doesNotEqual" ? ids(labels)[0] : ids(labels);
      expect(conditionsOf(document)(blockOf(document, "Q2").block.logic![0])).toEqual([[element, op, value]]);
      expect(logicIssues(issues)).toEqual([["Q2", "logic_imported"]]);
      expect(checkImportDraft(document)).toEqual([]);
    }
  );

  test.each([
    ["an answer the question does not have", "multipleChoiceSingle", "equals", ["Maybe"]],
    ["doesNotEqual of two answers", "multipleChoiceSingle", "doesNotEqual", ["Yes", "No"]],
    ["a comparison on a choice", "multipleChoiceSingle", "isGreaterThan", ["1"]],
    ["a comparison on several choices", "multipleChoiceMulti", "isLessThan", ["1"]],
    ["an unknown multi answer", "multipleChoiceMulti", "equals", ["Maybe"]],
  ] as const)("a choice condition on %s is reported, not imported", async (_name, kind, operator, values) => {
    const { document, issues } = await assemble(
      skipping(yesNo("R2", "Q1", { kind }), { operator, values: [...values] })
    );

    expect(document.blocks.every((block) => block.logic === undefined)).toBe(true);
    expect(logicIssues(issues)).toEqual([["Q2", "logic_not_imported"]]);
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "logic_not_imported", params: { description: "If No, go to Q4." } })
    );
  });

  test.each([
    ["isAnyOf one score", "nps", "isAnyOf", ["10"], [["q1", "equals", 10]]],
    [
      "isAnyOf scores",
      "rating",
      "isAnyOf",
      ["4", " 5 "],
      [
        [
          "or",
          [
            ["equals", 4],
            ["equals", 5],
          ],
        ],
      ],
    ],
    ["a comparison", "csat", "isGreaterThan", ["3"], [["q1", "isGreaterThan", 3]]],
    ["equals", "ces", "equals", ["2"], [["q1", "equals", 2]]],
    ["a number answer", "openText", "isLessThan", ["18"], [["q1", "isLessThan", 18]]],
  ] as const)(
    "a numeric condition (%s) compares the answer with numbers",
    async (_name, kind, operator, values, expected) => {
      const { document, issues } = await assemble(
        skipping(
          { kind, inputType: "number", range: kind === "rating" ? 5 : null },
          { operator, values: [...values] }
        )
      );

      expect(conditionsOf(document)(blockOf(document, "Q2").block.logic![0])).toEqual(expected);
      expect(logicIssues(issues)).toEqual([["Q2", "logic_imported"]]);
      expect(checkImportDraft(document)).toEqual([]);
    }
  );

  test.each([
    ["a value that is not a number", "nps", "number", "equals", ["high"]],
    ["no value", "nps", "number", "equals", []],
    ["an empty value, which Number() reads as 0", "nps", "number", "equals", ["  "]],
    ["a comparison with two numbers", "nps", "number", "isGreaterThan", ["3", "4"]],
    ["a text answer", "openText", "text", "equals", ["18"]],
    ["a question with no answer to compare", "date", "text", "equals", ["1"]],
  ] as const)(
    "a numeric condition on %s is reported, not imported",
    async (_name, kind, inputType, operator, values) => {
      const { document, issues } = await assemble(
        skipping({ kind, inputType }, { operator, values: [...values] })
      );

      expect(document.blocks.every((block) => block.logic === undefined)).toBe(true);
      expect(logicIssues(issues)).toEqual([["Q2", "logic_not_imported"]]);
    }
  );

  test("whether a question was answered is tested on any answerable question, never a skip of a required one", async () => {
    const answered = await assemble(skipping({}, { operator: "isSubmitted" }));
    expect(conditionsOf(answered.document)(blockOf(answered.document, "Q2").block.logic![0])).toEqual([
      ["q1", "isSubmitted", undefined],
    ]);

    const skippedOptional = await assemble(skipping({}, { operator: "isSkipped" }));
    expect(
      conditionsOf(skippedOptional.document)(blockOf(skippedOptional.document, "Q2").block.logic![0])
    ).toEqual([["q1", "isSkipped", undefined]]);

    const skippedRequired = await assemble(skipping({ required: true }, { operator: "isSkipped" }));
    expect(logicIssues(skippedRequired.issues)).toEqual([["Q2", "logic_not_imported"]]);

    const unanswerable = await assemble(skipping({ kind: "cta" }, { operator: "isSubmitted" }));
    expect(logicIssues(unanswerable.issues)).toEqual([["Q2", "logic_not_imported"]]);
  });

  test("a jump to the end goes to the ending; one back, nowhere or to an unknown question is reported", async () => {
    const toEnd = await assemble([
      ...skipping(yesNo("R2", "Q1"), { values: ["No"], target: "END" }),
      entry("R9", { kind: "ending", headline: text("Thanks") }),
    ]);
    expect(blockOf(toEnd.document, "Q2").block.logic![0].actions[0]).toMatchObject({
      target: toEnd.document.endings[0].id,
    });
    expect(checkImportDraft(toEnd.document)).toEqual([]);

    for (const target of ["Q1", null, "Q99"]) {
      const { document, issues } = await assemble(skipping(yesNo("R2", "Q1"), { values: ["No"], target }));
      expect(document.blocks.every((block) => block.logic === undefined)).toBe(true);
      expect(logicIssues(issues)).toEqual([["Q2", "logic_not_imported"]]);
    }
  });

  test("a rule names its question by the file's ID or by the line it starts on, any case and spacing", async () => {
    const { document, issues } = await assemble([
      yesNo("R2", "VIS 01"),
      entry("R3", { label: "Q2", rules: [rule({ question: "vis  01", values: ["No"], target: "r5" })] }),
      entry("R4", { label: "Q3", rules: [rule({ question: "r2", values: ["Yes"], target: "R5" })] }),
      entry("R5", { label: "Q4" }),
    ]);

    expect(logicIssues(issues)).toEqual([
      ["Q2", "logic_imported"],
      ["Q3", "logic_imported"],
    ]);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a jump reads its own question's answer", async () => {
    const { document, issues } = await assemble([
      yesNo("R2", "Q1", { rules: [rule({ question: "Q1", values: ["No"], target: "Q3" })] }),
      entry("R3", { label: "Q2" }),
      entry("R4", { label: "Q3" }),
    ]);

    expect(conditionsOf(document)(blockOf(document, "Q1").block.logic![0])).toEqual([
      ["q1", "equals", choiceId(document, "Q1", "No")],
    ]);
    expect(logicIssues(issues)).toEqual([["Q1", "logic_imported"]]);
  });

  test("without logic, every rule is reported as not imported and the draft carries none", async () => {
    const { document, issues } = await assemble(skipping(yesNo("R2", "Q1"), { values: ["No"] }), {
      withoutLogic: true,
    });

    expect(document.blocks.every((block) => block.logic === undefined)).toBe(true);
    expect(logicIssues(issues)).toEqual([["Q2", "logic_not_imported"]]);
  });
});
