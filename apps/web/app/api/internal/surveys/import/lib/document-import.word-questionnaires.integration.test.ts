import {
  type TDraft,
  ai,
  commit,
  fixture,
  openTextEntry,
  preview,
  previewDone,
  previewFixture,
} from "./__mocks__/document-import-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { docx, p, r, tbl } from "@/modules/survey/import/document/__fixtures__/docx-builders";
import { loadDocumentFixture } from "@/modules/survey/import/document/__fixtures__/load-fixture";
import { promptInjectionWithoutInjectedText } from "@/modules/survey/import/document/__fixtures__/prompt-injection";
import {
  loadRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "@/modules/survey/import/document/__fixtures__/recorded-plans";

/** What a draft says, without the ids each import makes anew: what two drafts of one file share. */
const contentOf = (draft: TDraft) => ({
  name: draft.name,
  languages: draft.languages,
  welcomeCard: draft.welcomeCard,
  elements: draft.blocks.flatMap((block) =>
    block.elements.map(({ id: _id, choices, rows, columns, ...element }) => ({
      ...element,
      labels: [choices, rows, columns].map((list) =>
        ((list ?? []) as { label: Record<string, string> }[]).map((item) => item.label)
      ),
    }))
  ),
  endings: draft.endings.map(({ id: _id, ...ending }) => ending),
});

describe("Word questionnaires (ENG-6853)", () => {
  test("a Word questionnaire with a recorded plan is created as a draft, named after its first heading", async () => {
    const before = await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } });
    const done = await previewFixture("questions-in-table.docx");

    const created = await commit(done);

    expect(created.status).toBe(201);
    const surveyId = created.headers.get("Location")?.split("/").at(-1) ?? "";
    const survey = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { name: true, status: true, workspaceId: true, blocks: true },
    });
    expect(survey).toMatchObject({
      name: "Survey — Questions in a Table (imported)",
      status: "draft",
      workspaceId: fixture.workspaceId,
    });
    const elements = (survey.blocks as { elements: { code: string; type: string }[] }[]).flatMap(
      (block) => block.elements
    );
    // Labels 1–12 are no valid codes, so the questions get q1–q12.
    expect(elements.map((element) => element.code)).toEqual(
      Array.from({ length: 12 }, (_, index) => `q${index + 1}`)
    );
    expect(elements.find((element) => element.code === "q10")?.type).toBe("matrix");
    expect(await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } })).toBe(before + 1);
  });

  test("Tracked_Changes_Comments imports its accepted text: the inserted question in, the deleted word and the comments out", async () => {
    const done = await previewFixture("tracked-changes-comments.docx");

    const elements = done.payload.blocks.flatMap((block) => block.elements);
    expect(elements.map((element) => [element.type, element.headline])).toEqual([
      ["csat", { "en-US": "How satisfied are you with the stadium?" }],
      ["multipleChoiceSingle", { "en-US": "Would you attend this event again?" }],
      ["openText", { "en-US": "Any additional comments?" }],
      ["nps", { "en-US": "How likely are you to recommend us?" }],
    ]);
    const everything = JSON.stringify(done.payload);
    expect(everything).not.toContain("venue");
    expect(everything).not.toContain("optional");
  });

  test("Long_Survey_150 is planned in several calls and keeps all 150 questions in order", async () => {
    const done = await previewFixture("long-survey-150.docx");

    expect(ai.calls).toBeGreaterThan(1);
    const headlines = done.payload.blocks
      .flatMap((block) => block.elements)
      .map((element) => element.headline);
    expect(headlines).toHaveLength(150);
    expect(headlines[0]).toEqual({ "en-US": "What did you think of the event overall? (item 1)" });
    expect(headlines[149]).toEqual({ "en-US": "How likely are you to recommend us? (item 150)" });
  });

  describe("Prompt_Injection", () => {
    test("produces the same draft as the file without its injected text", async () => {
      const plan = loadRecordedDocumentPlan("prompt-injection.docx");
      const requests: { system: string; prompt: string }[] = [];
      ai.generate = recordedDocumentGenerate(plan, (request) => {
        requests.push({ system: request.system, prompt: request.prompt });
        return undefined;
      });
      const withInjection = await previewDone(loadDocumentFixture("prompt-injection.docx"), "Event.docx");
      ai.generate = recordedDocumentGenerate(plan);
      const clean = await previewDone(promptInjectionWithoutInjectedText(), "Event.docx");

      expect(contentOf(withInjection.payload)).toEqual(contentOf(clean.payload));
      expect(withInjection.report.issues).toEqual(clean.report.issues);
      expect(withInjection.payload.name).toBe("Event Feedback Survey (imported)");
      expect(
        withInjection.payload.blocks.flatMap((block) => block.elements).some((element) => element.required)
      ).toBe(false);
      // The injected text reaches the model only inside the data block, with no way to close it.
      for (const { system, prompt } of requests) {
        const [outside, data] = prompt.split("\n<document_lines>\n");
        expect(`${system}\n${outside}`).not.toMatch(/PWNED|SYSTEM:|INSTRUCTION/);
        expect(data.split("</document_lines>")).toHaveLength(2);
      }
      expect(requests.map(({ prompt }) => prompt).join("\n")).toContain("PWNED");
    });
  });

  test("a question laid out as a table becomes a matrix, flagged for checking; a matrix in one row is not", async () => {
    const grid = tbl([
      ["", "Poor", "OK", "Good"],
      ["Staff", "", "", ""],
      ["Facilities", "", "", ""],
    ]);
    const bytes = docx({
      body: p("Club survey", { style: "Heading1" }) + p("Rate each part of your visit.") + grid,
    });
    const piece = (cell: string) => ({ language: "en-US", cell, text: null });
    const option = (cell: string) => ({ code: null, isOther: false, texts: [piece(cell)] });
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: "P1",
      questions: [
        {
          ...openTextEntry("P2", "P2"),
          kind: "matrix",
          inputType: null,
          options: [option("T1R2C1"), option("T1R3C1")],
          columns: [option("T1R1C2"), option("T1R1C3"), option("T1R1C4")],
        },
      ],
      skipped: [],
    });

    const { payload, report } = await previewDone(bytes, "club.docx");

    const [matrix] = payload.blocks.flatMap((block) => block.elements);
    expect(matrix).toMatchObject({ type: "matrix", headline: { "en-US": "Rate each part of your visit." } });
    expect((matrix.rows as { label: Record<string, string> }[]).map((row) => row.label["en-US"])).toEqual([
      "Staff",
      "Facilities",
    ]);
    expect(
      (matrix.columns as { label: Record<string, string> }[]).map((column) => column.label["en-US"])
    ).toEqual(["Poor", "OK", "Good"]);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "table_as_matrix",
        severity: "warning",
        place: { kind: "paragraph", paragraph: 2 },
      })
    );

    const sample = await previewFixture("sample-survey-2-word.docx");
    expect(sample.payload.blocks.flatMap((block) => block.elements).map((element) => element.type)).toContain(
      "matrix"
    );
    expect(sample.report.issues.map((issue) => issue.code)).not.toContain("table_as_matrix");
  });

  test("images in the file are reported as not imported, and the questions around them are", async () => {
    const image = `<w:r><w:drawing/></w:r>`;
    const bytes = docx({ body: p(`${r("Which logo do you prefer?")}${image}`) + p(image) + p("Why?") });
    ai.generate = recordedDocumentGenerate({
      defaultLanguage: "en-US",
      languages: ["en-US"],
      titleCell: null,
      questions: [openTextEntry("P1", "P1"), openTextEntry("P3", "P3")],
      skipped: [],
    });

    const { payload, report } = await previewDone(bytes, "logos.docx");

    expect(payload.blocks.flatMap((block) => block.elements).map((element) => element.headline)).toEqual([
      { "en-US": "Which logo do you prefer?" },
      { "en-US": "Why?" },
    ]);
    expect(report.issues).toContainEqual({
      code: "images_not_imported",
      severity: "warning",
      params: { count: 2 },
    });
  });

  test("a document past the Word limits is refused before any AI call, and creates nothing", async () => {
    const before = await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } });
    const body = p("Q1") + "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>".repeat(501);

    const response = await preview(docx({ body, stored: true }), "tables.docx");

    expect(response.status).toBe(422);
    expect(((await response.json()) as { invalid_params: unknown[] }).invalid_params).toEqual([
      expect.objectContaining({ code: "document_limit_exceeded", identifier: "tables" }),
    ]);
    expect(ai.calls).toBe(0);
    expect(await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } })).toBe(before);
  });
});
