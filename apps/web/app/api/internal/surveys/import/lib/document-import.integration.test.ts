import {
  type TDraft,
  ai,
  blockOf,
  choiceIdsOf,
  conditionOf,
  idOf,
  previewDone,
  previewFixture,
} from "./__mocks__/document-import-integration-setup";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { openZipArchive } from "@/modules/survey/import/core/zip";
import { loadDocumentFixture } from "@/modules/survey/import/document/__fixtures__/load-fixture";
import {
  type TRecordedDocumentPlan,
  linesInPrompt,
  loadRecordedDocumentPlan,
  planForLines,
  recordedDocumentGenerate,
} from "@/modules/survey/import/document/__fixtures__/recorded-plans";
import { readCsvDocument } from "@/modules/survey/import/document/read-csv";
import { readSheetDocument } from "@/modules/survey/import/document/read-sheet";
import { readWordDocument } from "@/modules/survey/import/document/read-word";

/** The file's texts per language column, whitespace collapsed: what every draft text must be part of. */
const fileTexts = (name: string, bytes: Uint8Array): string[] => {
  const readModel = () => {
    if (name.endsWith(".csv")) return readCsvDocument(new TextDecoder().decode(bytes));
    if (name.endsWith(".docx")) return readWordDocument(openZipArchive(bytes));
    return readSheetDocument(openZipArchive(bytes));
  };
  const model = readModel();
  return [...model.cells.values()].map((text) => text.replaceAll(/\s+/gu, " ").trim());
};

/** Every text the draft shows, in every language. */
const draftTexts = (draft: TDraft): string[] => {
  const texts: string[] = [];
  const collect = (value: unknown, key?: string) => {
    if (Array.isArray(value)) value.forEach((item) => collect(item));
    else if (typeof value === "object" && value !== null) {
      const isLocaleText = Object.hasOwn(value, draft.defaultLanguage);
      if (
        isLocaleText &&
        ["headline", "subheader", "label", "lowerLabel", "upperLabel"].includes(key ?? "")
      ) {
        for (const text of Object.values(value))
          if (typeof text === "string" && text !== "") texts.push(text);
      } else for (const [childKey, child] of Object.entries(value)) collect(child, childKey);
    }
  };
  collect(draft.blocks);
  collect(draft.welcomeCard);
  return texts;
};

/**
 * Preview a question list against its recorded plan and hold the draft to the file: every question
 * the plan placed is in it, in every language the file has, and every text is a cell of the file or a
 * part of one, as the file writes it. Nothing falls back to a whole cell, and no language misses a text.
 */
const expectWordForWord = async (name: string, bytes: Uint8Array, plan: TRecordedDocumentPlan) => {
  ai.generate = recordedDocumentGenerate(plan);
  const done = await previewDone(bytes, name);

  expect(done.report.source).toEqual({ kind: /\.(csv|xlsx|docx)$/.exec(name)?.[1], fileName: name });
  expect(done.payload.languages.every((language) => language.enabled)).toBe(true);
  const questionCount = plan.questions.filter(
    (entry) => !["welcome", "ending"].includes(String(entry.kind))
  ).length;
  expect(done.report.summary.questions).toBe(questionCount);

  const cells = fileTexts(name, bytes);
  const texts = draftTexts(done.payload);
  expect(texts.length).toBeGreaterThan(questionCount);
  expect(texts.filter((text) => !cells.some((cell) => cell.includes(text)))).toEqual([]);
  expect(done.report.issues.map((issue) => issue.code)).not.toContain("text_not_split");
  expect(done.report.issues.map((issue) => issue.code)).not.toContain("translation_missing");
  return done;
};

/**
 * Customer questionnaires, with plans recorded for them, kept outside the repository: a local check
 * that runs only with `DOCUMENT_IMPORT_LOCAL_FIXTURES` naming their folder, never in CI. The folder
 * holds `<name>.xlsx` or `<name>.csv` and `plans/<name>.plan.json` for each.
 */
// eslint-disable-next-line turbo/no-undeclared-env-vars -- a local test switch, not app config
const LOCAL_FIXTURES = process.env.DOCUMENT_IMPORT_LOCAL_FIXTURES;
const localFixtures = LOCAL_FIXTURES
  ? readdirSync(LOCAL_FIXTURES).filter((name) => /\.(xlsx|csv)$/.test(name))
  : [];

describe("document import, on files shaped like the ones it was built for", () => {
  test.each([
    ["library-visit.xlsx", ["en-US", "ar-SA"]],
    ["library-short.xlsx", ["en-US", "ar-SA"]],
    ["site-audit-checklist.xlsx", ["en-US"]],
    ["sample-survey-2.xlsx", ["en-US"]],
    ["sample-survey-2.csv", ["en-US"]],
    ["bilingual-en-de.docx", ["en-US", "de-DE"]],
    ["german-only.docx", ["de-DE"]],
    ["long-survey-150.docx", ["en-US"]],
    ["questions-in-table.docx", ["en-US"]],
    ["tracked-changes-comments.docx", ["en-US"]],
    ["sample-survey-2-word.docx", ["en-US"]],
  ])("%s imports word for word, in every language", async (name, languages) => {
    const done = await expectWordForWord(name, loadDocumentFixture(name), loadRecordedDocumentPlan(name));

    expect(done.payload.languages.map((language) => language.code)).toEqual(languages);
  });
});

describe.skipIf(!LOCAL_FIXTURES)("document import, on local customer files", () => {
  test.each(localFixtures)("%s imports word for word, in every language", async (name) => {
    const folder = LOCAL_FIXTURES ?? "";
    const { plan } = JSON.parse(
      readFileSync(join(folder, "plans", `${name.replace(/\.(xlsx|csv)$/, "")}.plan.json`), "utf8")
    ) as { plan: TRecordedDocumentPlan };

    await expectWordForWord(name, new Uint8Array(readFileSync(join(folder, name))), plan);
  });
});

describe("Sample_Survey_2's types", () => {
  test("become the Formbricks types the list names, with the ones Formbricks cannot hold reported", async () => {
    const { payload, report } = await previewFixture("sample-survey-2.csv");
    const elements = payload.blocks.flatMap((block) => block.elements);

    // Labels 01, 02, … are no valid codes, so the questions get q1, q2, … (05 and 13 are skipped).
    expect(elements.map((element) => [element.code, element.type])).toEqual([
      ["q1", "openText"],
      ["q2", "multipleChoiceSingle"],
      ["q3", "multipleChoiceSingle"],
      ["q4", "multipleChoiceMulti"],
      ["q5", "rating"],
      ["q6", "nps"],
      ["q7", "csat"],
      ["q8", "ces"],
      ["q9", "ranking"],
      ["q10", "matrix"],
      ["q11", "date"],
      ["q12", "fileUpload"],
      ["q13", "consent"],
    ]);
    const byCode = new Map(elements.map((element) => [element.code, element]));
    expect(byCode.get("q3")).toMatchObject({ displayType: "dropdown" });
    expect(byCode.get("q5")).toMatchObject({
      scale: "star",
      range: 5,
      lowerLabel: { "en-US": "Poor" },
      upperLabel: { "en-US": "Excellent" },
    });
    // The text to agree to is the consent's checkbox, once.
    expect(byCode.get("q13")).toMatchObject({ label: { "en-US": "I agree to the terms and conditions." } });
    expect(byCode.get("q13")).not.toHaveProperty("subheader");
    // Named by the ID the file gives them, the row they are on and what the row says, not by the
    // import's own key (ENG-7070, ENG-7429). A skipped question has no entry: its ID is read off its row.
    const skipped = report.issues.filter((issue) => issue.code === "question_skipped");
    expect(skipped.map((issue) => issue.place)).toEqual([6, 14, 17, 18].map((row) => ({ kind: "row", row })));
    expect(skipped.map((issue) => issue.questionTag)).toEqual(["05", "13", "16", "17"]);
    expect(skipped.every((issue) => (issue.questionText ?? "").length > 0)).toBe(true);
  });
});

describe("routing becomes logic", () => {
  test("a skip jumps from its question's block to the target's, flagged for checking", async () => {
    const { payload, report } = await previewFixture("library-visit.xlsx");

    // "IF answer is "In the city" or "In a nearby town" → Skip to Block 06"
    const source = blockOf(payload, "q3");
    const target = blockOf(payload, "q6");
    expect(conditionOf(source.block.logic![0])).toEqual([
      [idOf(payload, "q3"), "equalsOneOf", choiceIdsOf(payload, "q3", ["In the city", "In a nearby town"])],
    ]);
    expect(source.block.logic![0].actions[0].target).toBe(target.block.id);

    // Each of the sheet's three rules is in the report, for the user to check.
    expect(report.summary.importedLogicRules).toBe(3);
    expect(
      report.issues.filter((issue) => issue.code === "logic_imported").map((issue) => issue.questionTag)
    ).toEqual(["03", "08", "04"]);
  });

  test("a question asked only if an earlier answer holds is reached through the block before it", async () => {
    const { payload } = await previewFixture("library-visit.xlsx");

    // "04": "Ask if coded "further away" in Block 03" — the plan names the option the file means.
    const gated = blockOf(payload, "q4");
    const before = payload.blocks[gated.index - 1];
    expect(gated.block.elements).toHaveLength(1);
    expect(before.elements.map((element) => element.code)).toEqual(["q3"]);
    // The block's own skip comes first; past it, "04" is shown only to those who live further away.
    expect(before.logic?.map(conditionOf)).toEqual([
      [[idOf(payload, "q3"), "equalsOneOf", choiceIdsOf(payload, "q3", ["In the city", "In a nearby town"])]],
      [[idOf(payload, "q3"), "equals", choiceIdsOf(payload, "q3", ["Further away"])[0]]],
    ]);
    expect(before.logic?.map((rule) => rule.actions[0].target)).toEqual([
      blockOf(payload, "q6").block.id,
      gated.block.id,
    ]);
    expect(before.logicFallback).toBe(payload.blocks[gated.index + 1].id);
  });

  test("a run of conditional questions is routed from the block before it, each condition read before the run", async () => {
    const { payload, report } = await previewFixture("site-audit-checklist.xlsx");
    const vis04 = (labels: string[]) => choiceIdsOf(payload, "vis04", labels);

    // ARR01 asks those who came by public transport, ARR02–ARR04 drivers; ARR04 only drivers for whom
    // the car park was not easy to use.
    const run = ["arr01", "arr02", "arr03", "arr04"].map((code) => blockOf(payload, code));
    expect(run.map(({ index }) => index)).toEqual([0, 1, 2, 3].map((step) => run[0].index + step));
    const before = payload.blocks[run[0].index - 1];
    expect(before.elements.map((element) => element.code)).toEqual([
      "vis01",
      "vis02",
      "vis03",
      "vis04",
      "vis05",
    ]);
    expect(before.logic?.map((rule) => rule.actions[0].target)).toEqual(run.map(({ block }) => block.id));
    expect(conditionOf(before.logic![0])).toEqual([
      [idOf(payload, "vis04"), "equals", vis04(["Public transport (bus / tram)"])[0]],
    ]);
    // ARR05 is asked of everyone: it does not share a block with the conditional question before it.
    expect(before.logicFallback).toBe(blockOf(payload, "arr05").block.id);
    expect(blockOf(payload, "arr05").block.elements.map((element) => element.code)).toEqual(["arr05"]);
    // ARR04 is also asked only if ARR03 is 2, but ARR03 is inside the run: the block before the run,
    // which routes to ARR04, cannot read it yet. That rule is reported, not imported.
    expect(
      report.issues
        .filter((issue) => issue.questionTag === "ARR04")
        .map((issue) => issue.code)
        .sort()
    ).toEqual(["logic_imported", "logic_not_imported"]);
  });

  test("a rule naming an answer the question does not have is reported, not imported", async () => {
    const plan = loadRecordedDocumentPlan("library-short.xlsx");
    const question = plan.questions.find((entry) => entry.ref === "R4");
    if (!question) throw new Error("No R4 in the plan");
    question.rules = [
      { kind: "showIf", question: "01", operator: "equals", values: ["Sunday"], target: null },
    ];
    question.logicNotes = ["Asked only if 01 is Sunday."];

    const { payload, report } = await previewFixture("library-short.xlsx", plan);

    expect(payload.blocks.every((block) => block.logic === undefined)).toBe(true);
    expect(report.summary).toMatchObject({ logicRules: 1, importedLogicRules: 0 });
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "logic_not_imported",
        questionTag: "03",
        params: { description: "Asked only if 01 is Sunday." },
      })
    );
  });
});

describe("texts are the file's, word for word", () => {
  /** The short list's first question: its English cell with its choices, and its Arabic cell. */
  const withHeadline = (english: string) => {
    const plan = loadRecordedDocumentPlan("library-short.xlsx");
    const question = plan.questions.find((entry) => entry.ref === "R2");
    if (!question) throw new Error("No R2 in the plan");
    (question.headline as { language: string; text: string | null }[])[0].text = english;
    return plan;
  };

  test("a piece not in its cell is asked again, and kept once the retry quotes the cell", async () => {
    const wrong = withHeadline("On which day did you visit?");
    const right = loadRecordedDocumentPlan("library-short.xlsx");
    const prompts: string[] = [];
    ai.generate = recordedDocumentGenerate(right, (request) => {
      prompts.push(request.prompt);
      return planForLines(prompts.length === 1 ? wrong : right, linesInPrompt(request.prompt));
    });

    const done = await previewDone(loadDocumentFixture("library-short.xlsx"), "library-short.xlsx");

    expect(prompts).toHaveLength(2);
    expect(linesInPrompt(prompts[1])).toEqual(["R2"]);
    expect(prompts[1]).toContain("R2: a piece's text is not in its cell exactly");
    const element = done.payload.blocks[0].elements[0];
    expect(element.headline).toEqual({
      "en-US": "Which day did you visit?",
      "ar-SA": "في أي يوم زرت المكتبة؟",
    });
    expect(done.report.issues.map((issue) => issue.code)).not.toContain("text_not_split");
  });

  test("a piece not in its cell on the retry too makes the whole cell the headline, with a warning", async () => {
    const done = await previewFixture("library-short.xlsx", withHeadline("On which day did you visit?"));

    const element = done.payload.blocks[0].elements[0];
    expect(element).toMatchObject({ code: "q1", type: "openText" });
    expect(element.headline).toEqual({
      "en-US":
        "Which day did you visit? Choices: Monday; Tuesday; Wednesday; Thursday; Friday; Saturday; Other",
      "ar-SA": "في أي يوم زرت المكتبة؟ الخيارات: الاثنين؛ الثلاثاء؛ الأربعاء؛ الخميس؛ الجمعة؛ السبت؛ أخرى",
    });
    expect(done.report.issues).toContainEqual(
      expect.objectContaining({
        code: "text_not_split",
        severity: "warning",
        questionTag: "01",
        params: { cell: "C2" },
      })
    );
  });

  test("whitespace aside, a piece must match its cell exactly", async () => {
    // Line breaks and doubled spaces in the quote are the file's whitespace, not a different text.
    const done = await previewFixture("library-short.xlsx", withHeadline("Which day  did\nyou visit?"));

    expect(done.payload.blocks[0].elements[0].headline).toMatchObject({
      "en-US": "Which day did you visit?",
    });
    expect(done.report.issues.map((issue) => issue.code)).not.toContain("text_not_split");
  });
});
