import {
  WORKSPACE_ID,
  elementsOf,
  mocks,
  openTextEntry,
  planOf,
  prepareFixture,
  run,
} from "./__mocks__/pipeline-setup";
import { describe, expect, test } from "vitest";
import { AI_TRACING_FEATURE } from "@/lib/posthog/ai-tracing-feature";
import {
  linesInPrompt,
  loadRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "./__fixtures__/recorded-plans";
import { SKIPPED_QUESTIONS_PLAN, skippedQuestionsDocx } from "./__fixtures__/skipped-questions";
import { buildGridModel } from "./model";
import { prepareDocumentImport } from "./prepare";

describe("runDocumentImport: the AI's plan", () => {
  test("keeps a standalone Arabic question in the default language without adding a translation", async () => {
    const text = `# Import mix

1. How was your stay? 🏨
   - Great 😀
   - Bad 😞

2. ما رأيك في الخدمة؟

3. Any other comments?`;
    const prepared = prepareDocumentImport({ type: "csv", text, encoding: "utf-8" }, "Imported survey.txt");
    const question = (cell: string, headline: string, language = "en-US") => ({
      ...openTextEntry(cell, cell),
      headline: [{ cell, text: headline, language }],
    });
    const plan = planOf(
      [
        {
          ...question("P2", "How was your stay? 🏨"),
          kind: "multipleChoiceSingle",
          options: ["Great 😀", "Bad 😞"].map((label, index) => ({
            code: null,
            isOther: false,
            texts: [{ cell: `P${index + 3}`, language: "en-US", text: label }],
          })),
        },
        question("P5", "ما رأيك في الخدمة؟", "ar-EG"),
        question("P6", "Any other comments?"),
      ],
      { languages: ["en-US", "ar-EG"] }
    );

    const { payload, report } = await run(prepared, recordedDocumentGenerate(plan));

    expect(elementsOf(payload)).toMatchObject([
      { type: "multipleChoiceSingle", headline: { "en-US": "How was your stay? 🏨" } },
      { type: "openText", headline: { "en-US": "ما رأيك في الخدمة؟" } },
      { type: "openText", headline: { "en-US": "Any other comments?" } },
    ]);
    expect(payload.languages.map(({ code }) => code)).toEqual(["en-US"]);
    expect(report.issues.map(({ code }) => code)).not.toContain("question_skipped");
    expect(report.issues.map(({ code }) => code)).not.toContain("translation_missing");
  });

  test("keeps a paired translation alongside a standalone question in the same language", async () => {
    const text = "1. How was it? / كيف كان؟\n2. لماذا؟";
    const prepared = prepareDocumentImport({ type: "csv", text, encoding: "utf-8" }, "Survey.txt");
    const plan = planOf(
      [
        {
          ...openTextEntry("P1", "P1"),
          headline: [
            { cell: "P1", language: "en-US", text: "How was it?" },
            { cell: "P1", language: "ar-EG", text: "كيف كان؟" },
          ],
        },
        {
          ...openTextEntry("P2", "P2"),
          headline: [{ cell: "P2", language: "ar-EG", text: "لماذا؟" }],
        },
      ],
      { languages: ["en-US", "ar-EG"] }
    );

    const { payload, report } = await run(prepared, recordedDocumentGenerate(plan));

    expect(elementsOf(payload).map(({ headline }) => headline)).toEqual([
      { "en-US": "How was it?", "ar-EG": "كيف كان؟" },
      { "en-US": "لماذا؟", "ar-EG": "" },
    ]);
    expect(payload.languages).toContainEqual({ code: "ar-EG", default: false, enabled: false });
    expect(report.issues).toContainEqual({
      code: "translation_missing",
      severity: "warning",
      params: { language: "ar-EG", count: 1 },
    });
  });

  test("a Word file with three questions the import cannot map names each by its number and text (ENG-7429)", async () => {
    const { payload, report } = await run(
      prepareFixture("store-visit.docx", skippedQuestionsDocx()),
      recordedDocumentGenerate(SKIPPED_QUESTIONS_PLAN)
    );

    expect(elementsOf(payload)).toHaveLength(5);
    const skipped = report.issues.filter((issue) => issue.code === "question_skipped");
    expect(skipped).toEqual([
      {
        code: "question_skipped",
        severity: "warning",
        questionTag: "Q4",
        place: { kind: "paragraph", paragraph: 5 },
        questionText: "Please draw the route you took through the store on the flo…",
        params: { cause: "ai_skipped" },
      },
      {
        code: "question_skipped",
        severity: "warning",
        questionTag: "B4",
        place: { kind: "paragraph", paragraph: 7 },
        questionText: "Click on the shelf where you first looked for your product.",
        params: { cause: "ai_skipped" },
      },
      {
        code: "question_skipped",
        severity: "warning",
        questionTag: "Q7",
        place: { kind: "paragraph", paragraph: 8 },
        questionText: "Pick the picture that best matches your mood today.",
        params: { cause: "plan_invalid" },
      },
    ]);
    // Nothing internal reaches the report: no line key, no cuid, no element type, no reason of the AI's.
    const sent = JSON.stringify(report.issues);
    expect(sent).not.toMatch(/"P\d+"|pictureSelection|openText|Formbricks has no/);
    for (const element of elementsOf(payload)) expect(sent).not.toContain(element.id);
  });

  test("the same file with every question mapped reports no skipped question", async () => {
    const mapped = (ref: string, headline: string) => ({
      ...SKIPPED_QUESTIONS_PLAN.questions[0],
      ref,
      headline: [{ language: "en-US", cell: ref, text: headline }],
    });
    const plan = {
      ...SKIPPED_QUESTIONS_PLAN,
      questions: [
        ...SKIPPED_QUESTIONS_PLAN.questions.filter((entry) => entry.ref !== "P8"),
        mapped("P5", "Please draw the route you took through the store on the floor plan below."),
        mapped("P7", "Click on the shelf where you first looked for your product."),
        mapped("P8", "Pick the picture that best matches your mood today."),
      ],
      skipped: [],
    };

    const { payload, report } = await run(
      prepareFixture("store-visit.docx", skippedQuestionsDocx()),
      recordedDocumentGenerate(plan)
    );

    expect(elementsOf(payload)).toHaveLength(8);
    expect(report.issues.map((issue) => issue.code)).not.toContain("question_skipped");
  });

  test("an entry still wrong on the retry is dropped with a report line, by the line it starts on", async () => {
    const plan = planOf([
      openTextEntry("R1", "B1"),
      { ...openTextEntry("R2", "B2"), kind: "pictureSelection" },
    ]);
    const prompts: string[] = [];
    const generate = recordedDocumentGenerate(plan, (request) => {
      prompts.push(request.prompt);
      return undefined;
    });

    const { payload, report } = await run(
      {
        fileName: "list.csv",
        model: buildGridModel("csv", [
          ["Q1", "Name?"],
          ["Q2", "Address?"],
        ]),
      },
      generate
    );

    expect(prompts).toHaveLength(2);
    expect(linesInPrompt(prompts[1])).toEqual(["R2"]);
    expect(prompts[1]).toContain("R2: its kind is not allowed");
    expect(elementsOf(payload)).toHaveLength(1);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "question_skipped",
        severity: "warning",
        place: { kind: "row", row: 2 },
        params: { cause: "plan_invalid" },
      })
    );
    // The file's own ID for the question, never the import's key for its line (`R2`).
    expect(report.issues.find((issue) => issue.code === "question_skipped")?.questionTag).toBe("Q2");
    expect(report.issues.map((issue) => issue.questionTag)).not.toContain("R2");
  });

  test("an entry whose cells an earlier entry read is dropped with a report line, not silently", async () => {
    const file = {
      fileName: "two.csv",
      model: buildGridModel("csv", [["Q1"], ["How old are you?"], ["Q3"]]),
    };
    // R1 reads its own line and R2's; R2 is also planned on its own, reading the same cell.
    const plan = planOf([
      { ...openTextEntry("R1", "A1"), subheader: [{ language: "en-US", cell: "A2", text: null }] },
      openTextEntry("R2", "A2"),
      openTextEntry("R3", "A3"),
    ]);

    const { payload, report } = await run(file, recordedDocumentGenerate(plan));

    expect(elementsOf(payload).map((element) => element.headline)).toEqual([
      { "en-US": "Q1" },
      { "en-US": "Q3" },
    ]);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "question_skipped", params: { cause: "cells_taken" } })
    );
  });

  test("a skip with no reason left after cleaning is reported without one", async () => {
    const { report } = await run(
      {
        fileName: "list.csv",
        model: buildGridModel("csv", [
          ["Q1", "Name?"],
          ["Q2", "Photo"],
        ]),
      },
      recordedDocumentGenerate(
        planOf([openTextEntry("R1", "B1")], { skipped: [{ ref: "R2", reason: "   " }] })
      )
    );

    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "question_skipped",
        severity: "warning",
        place: { kind: "row", row: 2 },
        params: { cause: "ai_skipped" },
      })
    );
  });

  test("without a model of its own, the import asks the organization's, traced to the user", async () => {
    mocks.generateOrganizationAIObject.mockImplementation(
      recordedDocumentGenerate(loadRecordedDocumentPlan("library-short.xlsx"))
    );

    await run(prepareFixture("library-short.xlsx"), undefined);

    expect(mocks.generateOrganizationAIObject).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_1",
        aiTracing: {
          distinctId: "user_1",
          feature: AI_TRACING_FEATURE.SurveyImport,
          workspaceId: WORKSPACE_ID,
        },
        schemaName: "DocumentImportPlan",
        abortSignal: expect.any(AbortSignal),
        // The plan schema defaults what a JSON-object provider may leave out (`@formbricks/ai` turns
        // strict decoding off for whichever provider is configured).
        strictSchema: false,
      })
    );

    mocks.generateOrganizationAIObject.mockClear();
    await run(prepareFixture("library-short.xlsx"), undefined, { userId: null });
    expect(mocks.generateOrganizationAIObject.mock.calls[0][0].aiTracing).toBeUndefined();
  });

  test("a caller's own tracing replaces the user default, so an API key's import is traced too (ENG-7264)", async () => {
    mocks.generateOrganizationAIObject.mockImplementation(
      recordedDocumentGenerate(loadRecordedDocumentPlan("library-short.xlsx"))
    );
    const aiTracing = {
      distinctId: "organization:org_1",
      feature: AI_TRACING_FEATURE.SurveyTextImport,
      workspaceId: WORKSPACE_ID,
    };

    await run(prepareFixture("library-short.xlsx"), undefined, { userId: null, aiTracing });

    expect(mocks.generateOrganizationAIObject.mock.calls[0][0]).toMatchObject({
      organizationId: "org_1",
      aiTracing,
    });
  });
});
