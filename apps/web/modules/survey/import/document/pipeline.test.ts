import {
  WORKSPACE_ID,
  draftTexts,
  elementsOf,
  mocks,
  openTextEntry,
  planOf,
  prepareFixture,
  run,
  runFixture,
} from "./__mocks__/pipeline-setup";
import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { docx, p, r, tbl } from "./__fixtures__/docx-builders";
import { loadRecordedDocumentPlan, recordedDocumentGenerate } from "./__fixtures__/recorded-plans";
import { buildGridModel } from "./model";
import type { TRunDocumentImportParams } from "./pipeline";

describe("runDocumentImport, on files shaped like the ones it was built for", () => {
  test.each([
    ["library-visit.xlsx", ["en-US", "ar-SA"]],
    ["library-short.xlsx", ["en-US", "ar-SA"]],
    ["site-audit-checklist.xlsx", ["en-US"]],
    ["sample-survey-2.xlsx", ["en-US"]],
    ["sample-survey-2.csv", ["en-US"]],
    ["bilingual-en-de.docx", ["en-US", "de-DE"]],
    ["german-only.docx", ["de-DE"]],
    ["questions-in-table.docx", ["en-US"]],
    ["tracked-changes-comments.docx", ["en-US"]],
    ["sample-survey-2-word.docx", ["en-US"]],
  ])(
    "%s imports word for word, in every language, and passes the create's checks",
    async (name, languages) => {
      const plan = loadRecordedDocumentPlan(name);
      const prepared = prepareFixture(name);

      const { payload, report } = await run(prepared, recordedDocumentGenerate(plan));

      expect(payload.languages.map((language) => [language.code, language.enabled])).toEqual(
        languages.map((code) => [code, true])
      );
      const questionCount = plan.questions.filter(
        (entry) => !["welcome", "ending"].includes(String(entry.kind))
      ).length;
      expect(report.summary.questions).toBe(questionCount);
      const cells = [...prepared.model.cells.values()].map((text) => text.replaceAll(/\s+/gu, " ").trim());
      const texts = draftTexts(payload);
      expect(texts.length).toBeGreaterThan(questionCount);
      expect(texts.filter((text) => !cells.some((cell) => cell.includes(text)))).toEqual([]);
      expect(report.issues.map((issue) => issue.code)).not.toContain("text_not_split");
      expect(report.issues.map((issue) => issue.code)).not.toContain("translation_missing");
      expect(mocks.realCheckImportDraft(payload)).toEqual([]);
    }
  );

  test("reports its stages, the source, and the tokens its calls used", async () => {
    const onProgress = vi.fn<TRunDocumentImportParams["onProgress"]>();
    const result = await run(
      prepareFixture("library-short.xlsx"),
      recordedDocumentGenerate(loadRecordedDocumentPlan("library-short.xlsx")),
      { onProgress }
    );

    expect(onProgress.mock.calls.map(([stage]) => stage)).toEqual(["ai", "assembling"]);
    expect(result.report.source).toEqual({ kind: "xlsx", fileName: "library-short.xlsx" });
    // A document points at nothing outside itself, so the dialog creates it through the draft create, not
    // the Formbricks file's.
    expect(result).not.toHaveProperty("references");
    expect(result.usage?.inputTokens).toBeGreaterThan(0);
    expect(result.usage?.outputTokens).toBeGreaterThan(0);
  });

  test("Sample_Survey_2's types become the Formbricks types the list names, the ones it cannot hold reported", async () => {
    const { payload, report } = await runFixture("sample-survey-2.csv");

    // The file's IDs start with a digit, which a question code may not: each gets the default code, and
    // a report line says so (ADR 0106).
    expect(elementsOf(payload).map((element) => [element.code, element.type])).toEqual([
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
    const notKept = report.issues.filter((issue) => issue.code === "code_not_kept");
    // Numbered 01, 02, …: no label is a valid code, so one line counts them instead of one per question.
    expect(notKept).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        params: { cause: "invalid", count: expect.any(Number), label: "01", code: "q1" },
      },
    ]);
    expect(notKept[0].params?.count).toBeGreaterThan(1);
    const skipped = report.issues.filter((issue) => issue.code === "question_skipped");
    // Named by the ID the file gives them, where they are and what they say, never by the import's own
    // key (ENG-7070, ENG-7429). A skipped question has no entry: its ID is read off its line.
    expect(skipped.map((issue) => issue.questionTag)).toEqual(["05", "13", "16", "17"]);
    expect(skipped.map((issue) => issue.place)).toEqual([6, 14, 17, 18].map((row) => ({ kind: "row", row })));
    expect(skipped.every((issue) => (issue.questionText ?? "").length > 0)).toBe(true);
    expect(skipped[0].severity).toBe("warning");
    // The AI's reason is not passed on: it said Formbricks has no picture selection, which it has.
    expect(skipped[0].params).toEqual({ cause: "ai_skipped" });
  });

  test("routing becomes logic, every rule reported by the question's ID for checking", async () => {
    const { report } = await runFixture("library-visit.xlsx");

    expect(report.summary.importedLogicRules).toBe(3);
    expect(
      report.issues.filter((issue) => issue.code === "logic_imported").map((issue) => issue.questionTag)
    ).toEqual(["03", "08", "04"]);
  });
});

describe("runDocumentImport: naming", () => {
  const xlsx = (rows: string[][], title?: string) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
    if (title) book.Props = { Title: title };
    return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
  };
  const titled = planOf([openTextEntry("R2", "B2")], { titleCell: "A1" });
  const nameOf = async (bytes: Uint8Array, fileName: string, plan = titled) =>
    (await run(prepareFixture(fileName, bytes), recordedDocumentGenerate(plan))).payload.name;

  test("the title the file declares comes first, then the title line the AI found, then the file name", async () => {
    const rows = [["Title line"], ["Q1", "How old are you?"]];

    expect(await nameOf(xlsx(rows, "Visitor survey"), "book.xlsx")).toBe("Visitor survey (imported)");
    expect(await nameOf(xlsx(rows), "book.xlsx")).toBe("Title line (imported)");
    expect(await nameOf(xlsx(rows), "Visitor feedback.xlsx", { ...titled, titleCell: null })).toBe(
      "Visitor feedback (imported)"
    );
  });

  test("a title cell the file does not have is ignored", async () => {
    const plan = { ...titled, titleCell: "Z99" };

    expect(await nameOf(xlsx([["Title line"], ["Q1", "How old?"]]), "book.xlsx", plan)).toBe(
      "book (imported)"
    );
  });

  test("a name with nothing left after cleaning falls back to a fixed one; a long one is cut", async () => {
    const plan = { ...titled, titleCell: null };

    expect(await nameOf(xlsx([["x"], ["Q1", "How old?"]]), ".xlsx", plan)).toBe(".xlsx (imported)");
    expect(await nameOf(xlsx([["x"], ["Q1", "How old?"]], "   "), " .xlsx", plan)).toBe(
      "Imported survey (imported)"
    );
    const long = await nameOf(xlsx([["x"], ["Q1", "How old?"]], "A".repeat(300)), "book.xlsx", plan);
    expect(long).toBe(`${"A".repeat(200)} (imported)`);
  });

  test("an imported name already taken in the workspace is numbered", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ name: "library-short (imported)" }] as never);

    const { payload } = await runFixture("library-short.xlsx");

    expect(payload.name).toBe("library-short (imported 2)");
    expect(vi.mocked(prisma.survey.findMany).mock.calls[0][0]?.where).toMatchObject({
      workspaceId: WORKSPACE_ID,
    });
  });
});

describe("runDocumentImport: what the file holds that the draft cannot", () => {
  test("says how a text file was read, and which sheets it skipped", async () => {
    const model = buildGridModel("csv", [["Q1", "Wie groß?"]], {
      encoding: "windows-1252",
      skippedParts: ["Notes", "Codes"],
    });

    const { report } = await run(
      { fileName: "list.csv", model },
      recordedDocumentGenerate(
        planOf([openTextEntry("R1", "B1", "de-DE")], { defaultLanguage: "de-DE", languages: ["de-DE"] })
      )
    );

    expect(report.issues).toContainEqual({
      code: "file_encoding",
      severity: "info",
      params: { encoding: "windows-1252" },
    });
    expect(report.issues).toContainEqual({
      code: "sheets_skipped",
      severity: "info",
      params: { sheets: "Notes, Codes" },
    });
  });

  test.each(["utf-8", "utf-16le"] as const)(
    "says nothing of the encoding of a file read as %s, as it was written",
    async (encoding) => {
      const model = buildGridModel("csv", [["Q1", "Wie groß?"]], { encoding });

      const { report } = await run(
        { fileName: "list.csv", model },
        recordedDocumentGenerate(
          planOf([openTextEntry("R1", "B1", "de-DE")], { defaultLanguage: "de-DE", languages: ["de-DE"] })
        )
      );

      expect(report.issues.map((issue) => issue.code)).not.toContain("file_encoding");
    }
  );

  test("a question laid out as a table becomes a matrix, flagged for checking, and images are reported", async () => {
    const image = "<w:r><w:drawing/></w:r>";
    const bytes = docx({
      body:
        p("Club survey", { style: "Heading1" }) +
        p(`${r("Rate each part of your visit.")}${image}`) +
        tbl([
          ["", "Poor", "OK", "Good"],
          ["Staff", "", "", ""],
          ["Facilities", "", "", ""],
        ]),
    });
    const option = (cell: string) => ({
      code: null,
      isOther: false,
      texts: [{ language: "en-US", cell, text: null }],
    });
    const plan = planOf(
      [
        {
          ...openTextEntry("P2", "P2"),
          kind: "matrix",
          inputType: null,
          options: [option("T1R2C1"), option("T1R3C1")],
          columns: [option("T1R1C2"), option("T1R1C3"), option("T1R1C4")],
        },
      ],
      { titleCell: "P1" }
    );

    const { payload, report } = await run(prepareFixture("club.docx", bytes), recordedDocumentGenerate(plan));

    expect(payload.name).toBe("Club survey (imported)");
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "table_as_matrix",
        severity: "warning",
        place: { kind: "paragraph", paragraph: 2 },
      })
    );
    expect(report.issues).toContainEqual({
      code: "images_not_imported",
      severity: "warning",
      params: { count: 1 },
    });
  });

  test("a matrix whose texts all sit in one row is not flagged", async () => {
    const { report } = await runFixture("sample-survey-2-word.docx");

    expect(report.issues.map((issue) => issue.code)).not.toContain("table_as_matrix");
  });
});
