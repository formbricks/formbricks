import {
  ai,
  blockOf,
  choiceIdsOf,
  commit,
  conditionOf,
  fixture,
  idOf,
  openTextEntry,
  preview,
  previewDone,
  previewFixture,
  readEvents,
} from "./__mocks__/document-import-integration-setup";
import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { prisma } from "@formbricks/database";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { EXCEL_EXPORT_ROUND_TRIP_SURVEY } from "@/modules/survey/import/document/__fixtures__/excel-export-survey";
import { loadDocumentFixture } from "@/modules/survey/import/document/__fixtures__/load-fixture";
import {
  type TRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "@/modules/survey/import/document/__fixtures__/recorded-plans";

describe("naming", () => {
  test("a document is named from its title property, else the title line the AI found, else its file name", async () => {
    const titled = await previewFixture("site-audit-checklist.xlsx");
    expect(titled.payload.name).toBe("CITY PARKS | SITE AUDIT CHECKLIST (imported)");

    const untitled = await previewFixture("sample-survey-2.csv");
    expect(untitled.payload.name).toBe("sample-survey-2 (imported)");

    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Title line"], ["Q1", "How old are you?"]]),
      "Sheet1"
    );
    book.Props = { Title: "Visitor survey" };
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: "A1",
      questions: [openTextEntry("R2", "B2")],
      skipped: [],
    });
    expect((await previewDone(bytes, "book.xlsx")).payload.name).toBe("Visitor survey (imported)");
  });

  test("an imported name already taken in the workspace is numbered, through the import's create", async () => {
    const first = await previewFixture("library-short.xlsx");
    const created = await commit(first);
    expect(created.status).toBe(201);
    const surveyId = created.headers.get("Location")?.split("/").at(-1) ?? "";
    const survey = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { name: true } });
    expect(survey.name).toBe("library-short (imported)");

    const second = await previewFixture("library-short.xlsx");
    expect(second.payload.name).toBe("library-short (imported 2)");
  });
});

describe("the AI ceiling", () => {
  const surveyCount = () => prisma.survey.count({ where: { workspaceId: fixture.workspaceId } });

  test("a file of more than 240k characters is refused before any AI call, pointing at MCP", async () => {
    const before = await surveyCount();
    // 100 rows of 2,401 characters: within the sheet limits, past the AI's.
    const csv = Array.from(
      { length: 100 },
      (_, index) => `Q${index},${"x".repeat(2_400 - String(index).length)}`
    ).join("\n");

    const response = await preview(new TextEncoder().encode(csv), "large.csv");

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { invalid_params: { code: string; identifier: string }[] };
    expect(problem.invalid_params).toEqual([
      expect.objectContaining({ code: "document_limit_exceeded", identifier: "source_size" }),
    ]);
    expect(ai.calls).toBe(0);
    expect(await surveyCount()).toBe(before);
  });

  test("a file of exactly 240k characters is planned", async () => {
    const csv = Array.from(
      { length: 100 },
      (_, index) => `Q${index},${"x".repeat(2_400 - 1 - String(index).length)}`
    ).join("\n");
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: null,
      questions: [openTextEntry("R1", "B1")],
      skipped: [],
    });

    const done = await previewDone(new TextEncoder().encode(csv), "at-limit.csv");

    expect(done.report.summary.questions).toBe(1);
  });

  test("a file whose every line the AI answers as no question has nothing to import, not a retry", async () => {
    const before = await surveyCount();
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: null,
      questions: [],
      skipped: [
        { ref: "R1", reason: "A heading" },
        { ref: "R2", reason: "A note" },
      ],
    });

    const events = await readEvents(await preview(new TextEncoder().encode("Heading\nNote"), "notes.csv"));

    expect(events.at(-1)).toMatchObject({ type: "error", code: "import_nothing_importable" });
    expect(await surveyCount()).toBe(before);
  });

  test("a plan of more than 200 questions fails without a draft, pointing at MCP, and creates nothing", async () => {
    const before = await surveyCount();
    const rows = (count: number) => Array.from({ length: count }, (_, index) => `Q${index + 1}`).join("\n");
    const planOf = (count: number): TRecordedDocumentPlan => ({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: null,
      questions: Array.from({ length: count }, (_, index) => openTextEntry(`R${index + 1}`, `A${index + 1}`)),
      skipped: [],
    });

    ai.generate = recordedDocumentGenerate(planOf(201));
    const events = await readEvents(await preview(new TextEncoder().encode(rows(201)), "many.csv"));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "import_too_large" });
    expect(events.some((event) => event.type === "done")).toBe(false);
    expect(await surveyCount()).toBe(before);

    ai.generate = recordedDocumentGenerate(planOf(200));
    expect(
      (await previewDone(new TextEncoder().encode(rows(200)), "two-hundred.csv")).report.summary.questions
    ).toBe(200);
  });
});

describe("a CSV's encoding", () => {
  test("a list Excel saved as Windows-1252 imports with its umlauts and euro signs, and says how it was read", async () => {
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "de-DE",
      languages: ["de-DE"],
      titleCell: null,
      questions: [
        {
          ...openTextEntry("R2", "B2"),
          kind: "multipleChoiceSingle",
          inputType: null,
          headline: [{ language: "de-DE", cell: "B2", text: null }],
          options: ["Unter 100 €", "Über 100 €"].map((text) => ({
            code: null,
            isOther: false,
            texts: [{ language: "de-DE", cell: "C2", text }],
          })),
        },
        { ...openTextEntry("R4", "B4"), headline: [{ language: "de-DE", cell: "B4", text: null }] },
      ],
      skipped: [],
    });

    const { payload, report } = await previewDone(loadDocumentFixture("budget-cp1252.csv"), "budget.csv");

    const [budget, liked] = payload.blocks.flatMap((block) => block.elements);
    expect(budget.headline).toEqual({ "de-DE": "Wie groß ist Ihr Budget in €?" });
    expect((budget.choices as { label: Record<string, string> }[]).map((choice) => choice.label)).toEqual([
      { "de-DE": "Unter 100 €" },
      { "de-DE": "Über 100 €" },
    ]);
    expect(liked.headline).toEqual({ "de-DE": "Was hat Ihnen gefallen? (Größe, Lage, Öffnungszeiten)" });
    expect(report.issues).toContainEqual({
      code: "file_encoding",
      severity: "info",
      params: { encoding: "windows-1252" },
    });
  });
});

describe("the Excel export (ENG-6849)", () => {
  // The survey the export names is not in this workspace, so the workbook is a spreadsheet like any
  // other (ENG-6809): read by the document import, into a new survey.
  test("of a survey the user can't update imports as a new survey, word for word in both languages, with its logic", async () => {
    const bytes = writeExcelExport({
      survey: EXCEL_EXPORT_ROUND_TRIP_SURVEY,
      t: createIcuTranslate("en-US"),
      locale: "en-US",
    });
    const piece = (cell: string, language: "en" | "de") => ({ language, cell, text: null });
    const both = (row: number) => [piece(`D${row}`, "en"), piece(`E${row}`, "de")];
    const entry = (ref: string, kind: string, fields: Record<string, unknown>) => ({
      ...openTextEntry(ref, ""),
      inputType: null,
      kind,
      ...fields,
    });
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en",
      languages: ["en", "de"],
      titleCell: null,
      questions: [
        entry("R2", "welcome", { headline: both(2) }),
        entry("R3", "multipleChoiceSingle", {
          idCell: "B3",
          required: true,
          headline: both(3),
          options: [4, 5].map((row) => ({ code: null, isOther: false, texts: both(row) })),
          rules: [
            { kind: "skipTo", question: "visited", operator: "equals", values: ["No"], target: "improve" },
          ],
          logicNotes: ["If the answer is No, jump to improve."],
        }),
        entry("R6", "nps", {
          idCell: "B6",
          required: true,
          headline: both(6),
          lowerLabel: both(7),
          upperLabel: both(8),
        }),
        entry("R9", "openText", { idCell: "B9", inputType: "text", headline: both(9) }),
        entry("R10", "ending", { headline: both(10), subheader: both(11) }),
      ],
      skipped: [],
    });

    const done = await previewDone(bytes, "Visitor feedback.xlsx");
    const created = await commit(done);
    expect(created.status).toBe(201);

    const { payload } = done;
    expect(payload.languages.map((language) => language.code)).toEqual(["en-US", "de-DE"]);
    expect(payload.welcomeCard?.headline).toEqual({ "en-US": "Welcome", "de-DE": "Willkommen" });
    expect(
      payload.blocks.flatMap((block) => block.elements).map((element) => [element.code, element.headline])
    ).toEqual([
      ["visited", { "en-US": "Have you visited us before?", "de-DE": "Waren Sie schon einmal bei uns?" }],
      ["recommend", { "en-US": "Would you recommend us?", "de-DE": "Würden Sie uns empfehlen?" }],
      ["improve", { "en-US": "What should we improve?", "de-DE": "Was sollen wir verbessern?" }],
    ]);
    expect(choiceIdsOf(payload, "visited", ["Yes", "No"]).every(Boolean)).toBe(true);
    expect(payload.endings[0]).toMatchObject({
      headline: { "en-US": "Thank you!", "de-DE": "Danke!" },
      subheader: { "en-US": "See you soon.", "de-DE": "Bis bald." },
    });
    const visited = blockOf(payload, "visited").block;
    expect(conditionOf(visited.logic![0])).toEqual([
      [idOf(payload, "visited"), "equals", choiceIdsOf(payload, "visited", ["No"])[0]],
    ]);
    expect(visited.logic![0].actions[0].target).toBe(blockOf(payload, "improve").block.id);
    // The Survey sheet is one the user sees, so the report says it was not read; the very hidden meta
    // sheet is the file's bookkeeping, not a sheet the user skipped.
    expect(done.report.issues.find((issue) => issue.code === "sheets_skipped")).toMatchObject({
      params: { sheets: "Survey" },
    });
  });
});
