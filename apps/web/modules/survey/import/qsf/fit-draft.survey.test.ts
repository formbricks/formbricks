import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { checkImportDraft } from "../core/final-gate";
import { measureDraftBytes } from "../core/fit-draft";
import { SURVEY_IMPORT_MAX_DRAFT_BYTES } from "../limits";
import { refsInPrompt } from "./__fixtures__/recorded-plans";
import { type TQsfPlanGenerate, planQsfImport } from "./ai-plan";
import { assembleQsfDraft } from "./assemble";
import { DEFAULT_ENDING_TEXT_BYTES, fitQsfSurveyToCreateLimit } from "./fit-draft";
import { readQsf } from "./read-qsf";
import { sanitizeQsfTexts } from "./sanitize-text";

describe("fitQsfSurveyToCreateLimit", () => {
  /** Questions of `options` options on pages of 5, every text in `languages` too, `textChars` long. */
  const buildQsf = (shape: {
    questions: number;
    options: number;
    languages: string[];
    textChars: number;
    /** Every block behind a branch, so each page carries a logic rule. */
    branches?: boolean;
    /** A trailing Timing question, a type the import skips, its text this long. */
    timingChars?: number;
  }) => {
    const pad = "y".repeat(shape.textChars);
    const refs = Array.from({ length: shape.questions }, (_, q) => `QID${q + 1}`);
    const elements = refs.map((ref, q) => {
      const choices = Object.fromEntries(
        Array.from({ length: shape.options }, (_, i) => [
          String(i + 1),
          { Display: `Option ${i + 1} ${pad}` },
        ])
      );
      return {
        Element: "SQ",
        PrimaryAttribute: ref,
        Payload: {
          QuestionText: `<p>Question ${q} & ${pad}</p>`,
          DataExportTag: `Q${q + 1}`,
          QuestionType: "MC",
          Selector: "SAVR",
          Choices: choices,
          Language: Object.fromEntries(
            shape.languages.map((code) => [code, { QuestionText: `${code} "${q}" ${pad}`, Choices: choices }])
          ),
        },
      };
    });
    const blocks = Array.from({ length: Math.ceil(shape.questions / 5) }, (_, b) => ({
      ID: `BL_${b}`,
      Description: `Block ${b}`,
      BlockElements: refs.slice(b * 5, b * 5 + 5).map((ref) => ({ Type: "Question", QuestionID: ref })),
    }));
    if (shape.timingChars !== undefined) {
      const ref = `QID${shape.questions + 1}`;
      elements.push({
        Element: "SQ",
        PrimaryAttribute: ref,
        Payload: {
          QuestionText: `Timing ${"t".repeat(shape.timingChars)}`,
          DataExportTag: "Q_timing",
          QuestionType: "Timing",
          Selector: "PageTimer",
          Choices: {},
          Language: {},
        },
      });
      blocks.at(-1)?.BlockElements.push({ Type: "Question", QuestionID: ref });
    }
    return {
      SurveyEntry: { SurveyName: "Fit", SurveyLanguage: "EN" },
      SurveyElements: [
        ...elements,
        { Element: "BL", Payload: blocks },
        {
          Element: "FL",
          Payload: {
            Flow: blocks.map((block) =>
              shape.branches
                ? { Type: "Branch", BranchLogic: {}, Flow: [{ Type: "Block", ID: block.ID }] }
                : { Type: "Block", ID: block.ID }
            ),
          },
        },
      ],
    };
  };

  const asMultipleChoice: TQsfPlanGenerate = (request) =>
    Promise.resolve({
      object: {
        questions: refsInPrompt(request.prompt).map((ref) => ({
          ref,
          type: "multipleChoiceSingle",
          required: false,
          choicesFrom: "choices",
          rowsFrom: null,
          columnsFrom: null,
          otherChoiceKey: null,
          noneChoiceKey: null,
          labelKey: null,
          excludedKeys: [],
          contactFields: [],
          inputType: null,
          scale: null,
          range: null,
          format: null,
          logicNotes: [],
        })),
        skipped: [],
        pages: [],
      },
    });

  /** Read, sanitize and fit the survey, then plan and assemble what is left. */
  const fitAndAssemble = async (qsf: Record<string, unknown>, maxBytes: number) => {
    const survey = readQsf(qsf);
    const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
    const fit = fitQsfSurveyToCreateLimit(survey, texts, maxBytes);
    const { plan, issues: planIssues } = await planQsfImport({
      survey,
      texts,
      generate: asMultipleChoice,
      signal: new AbortController().signal,
      deadline: performance.now() + 120_000,
    });
    const assembly = await assembleQsfDraft({
      survey,
      texts,
      plan,
      workspaceId: "clxx1234567890123456789012",
      name: `${survey.name} (imported)`,
      allowExternalUrls: true,
    });
    return { survey, fit, assembly, planIssues };
  };

  test("allows for the longest default ending in any app language", () => {
    const localesDir = fileURLToPath(new URL("../../../../locales/", import.meta.url));
    const longest = readdirSync(localesDir)
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => {
        const { templates } = JSON.parse(readFileSync(join(localesDir, name), "utf8")) as {
          templates: Record<string, string>;
        };
        return [templates.default_ending_card_headline, templates.default_ending_card_subheader];
      })
      .map((text) => new TextEncoder().encode(JSON.stringify(text)).length);

    expect(Math.max(...longest)).toBeLessThanOrEqual(DEFAULT_ENDING_TEXT_BYTES);
  });

  test("leaves a survey that fits as it is", async () => {
    const { fit, survey, assembly } = await fitAndAssemble(
      buildQsf({ questions: 10, options: 4, languages: ["FR", "DE"], textChars: 20 }),
      SURVEY_IMPORT_MAX_DRAFT_BYTES
    );

    expect(fit.issues).toEqual([]);
    expect(survey.languages).toEqual(["fr-FR", "de-DE"]);
    expect(assembly.document.blocks.flatMap((block) => block.elements)).toHaveLength(10);
  });

  test("drops the languages the file declares last first, and what is left fits once assembled", async () => {
    const qsf = buildQsf({ questions: 20, options: 6, languages: ["FR", "DE", "AR"], textChars: 200 });
    const full = await fitAndAssemble(qsf, Number.MAX_SAFE_INTEGER);
    // Room for the default language and one more, with a little to spare: each is about a quarter.
    const maxBytes = Math.floor(measureDraftBytes(full.assembly.document) * 0.6);

    const { fit, survey, assembly } = await fitAndAssemble(qsf, maxBytes);

    // Declared French, German, Arabic: Arabic goes first, then German.
    expect(fit.issues).toEqual([
      {
        code: "language_skipped",
        severity: "warning",
        params: { code: "ar-EG", cause: "draft_too_large", order: "last_declared_first" },
      },
      {
        code: "language_skipped",
        severity: "warning",
        params: { code: "de-DE", cause: "draft_too_large", order: "last_declared_first" },
      },
    ]);
    expect(survey.languages).toEqual(["fr-FR"]);
    expect(measureDraftBytes(assembly.document)).toBeLessThanOrEqual(maxBytes);
  });

  test("cuts trailing questions and the pages they empty before planning, and what is left fits", async () => {
    const qsf = buildQsf({ questions: 30, options: 4, languages: [], textChars: 1_000 });
    const full = await fitAndAssemble(qsf, Number.MAX_SAFE_INTEGER);
    const maxBytes = Math.floor(measureDraftBytes(full.assembly.document) * 0.4);

    const { fit, survey, assembly } = await fitAndAssemble(qsf, maxBytes);

    const cut = fit.issues.map((issue) => issue.questionRef);
    expect(cut.length).toBeGreaterThan(0);
    // The trailing run, in flow order, each with its id.
    expect(cut).toEqual(Array.from({ length: cut.length }, (_, i) => `QID${30 - cut.length + i + 1}`));
    expect(fit.issues.every((issue) => issue.params?.cause === "draft_too_large")).toBe(true);
    expect([...fit.cutRefs]).toEqual(cut);
    expect(survey.pages.every((page) => page.questionRefs.length > 0)).toBe(true);
    expect(survey.pages.flatMap((page) => page.questionRefs)).toHaveLength(30 - cut.length);
    expect(measureDraftBytes(assembly.document)).toBeLessThanOrEqual(maxBytes);
    expect(checkImportDraft(assembly.document)).toEqual([]);
  });

  test("neither weighs nor cuts a question the import skips for its type, which keeps its own line", async () => {
    // A long Timing question last: no draft holds it, so it must neither be cut for size nor push a
    // question the draft does hold out of it.
    const shape = { questions: 30, options: 4, languages: [], textChars: 1_000 };
    const full = await fitAndAssemble(buildQsf(shape), Number.MAX_SAFE_INTEGER);
    const maxBytes = Math.floor(measureDraftBytes(full.assembly.document) * 0.4);

    const without = await fitAndAssemble(buildQsf(shape), maxBytes);
    const withTiming = await fitAndAssemble(buildQsf({ ...shape, timingChars: 40_000 }), maxBytes);

    const cut = withTiming.fit.issues.map((issue) => issue.questionRef);
    expect(cut.length).toBeGreaterThan(0);
    // The same real questions cut as without it, and not the Timing question.
    expect(cut).toEqual(without.fit.issues.map((issue) => issue.questionRef));
    expect(cut).not.toContain("QID31");
    expect(withTiming.planIssues).toContainEqual({
      code: "question_skipped",
      severity: "info",
      questionTag: "Q_timing",
      questionRef: "QID31",
      params: { cause: "unsupported_type", qualtricsType: "Timing" },
    });
    expect(measureDraftBytes(withTiming.assembly.document)).toBeLessThanOrEqual(maxBytes);
    expect(checkImportDraft(withTiming.assembly.document)).toEqual([]);
  });

  test("leaves no logic line behind for a page it cut whole", async () => {
    const qsf = buildQsf({ questions: 30, options: 4, languages: [], textChars: 1_000, branches: true });
    const full = await fitAndAssemble(qsf, Number.MAX_SAFE_INTEGER);
    const maxBytes = Math.floor(measureDraftBytes(full.assembly.document) * 0.4);

    const { assembly } = await fitAndAssemble(qsf, maxBytes);

    const logicLines = assembly.issues.filter((issue) => issue.code === "logic_not_imported");
    // One branch per kept page, each under the page's first question; none named after a cut block.
    expect(logicLines).toHaveLength(assembly.document.blocks.length);
    expect(logicLines.some((issue) => issue.params?.block !== undefined)).toBe(false);
  });
});
