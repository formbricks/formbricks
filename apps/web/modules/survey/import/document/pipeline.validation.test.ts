import {
  elementsOf,
  failureOf,
  mocks,
  openTextEntry,
  planOf,
  prepareFixture,
  run,
} from "./__mocks__/pipeline-setup";
import { describe, expect, test } from "vitest";
import type { TImportPlanRequest } from "../core/ai-plan";
import type { TSurveyImportDraft } from "../core/draft";
import { loadDocumentFixture } from "./__fixtures__/load-fixture";
import { promptInjectionWithoutInjectedText } from "./__fixtures__/prompt-injection";
import {
  type TRecordedDocumentPlan,
  loadRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "./__fixtures__/recorded-plans";
import { readDocumentPlace } from "./issue-subject";
import { buildGridModel } from "./model";
import type { TPreparedDocumentImport } from "./prepare";

describe("runDocumentImport: the final gate", () => {
  const prepared = (): TPreparedDocumentImport => ({
    fileName: "list.csv",
    model: buildGridModel("csv", [
      ["Q1", "Do you drive?", "Yes", "No"],
      ["Q2", "Which car?"],
      ["Q3", "Anything else?"],
    ]),
  });
  const plan = planOf([
    {
      ...openTextEntry("R1", "B1"),
      kind: "multipleChoiceSingle",
      idCell: "A1",
      inputType: null,
      options: ["C1", "D1"].map((cell) => ({
        code: null,
        isOther: false,
        texts: [{ language: "en-US", cell, text: null }],
      })),
    },
    {
      ...openTextEntry("R2", "B2"),
      idCell: "A2",
      rules: [{ kind: "showIf", question: "Q1", operator: "equals", values: ["Yes"], target: null }],
    },
    { ...openTextEntry("R3", "B3"), idCell: "A3" },
  ]);
  const generate = () => recordedDocumentGenerate(plan);

  test("an element the create would refuse is dropped and reported, and the rest is imported", async () => {
    mocks.checkImportDraft.mockImplementationOnce(() => [
      { name: "blocks.2.elements.0.headline", reason: "Refused" },
    ]);

    const { payload, report } = await run(prepared(), generate());

    expect(elementsOf(payload).map((element) => element.code)).toEqual(["q1", "q2"]);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "question_skipped",
        severity: "warning",
        questionTag: "Q3",
        params: { cause: "validation_failed" },
      })
    );
    expect(mocks.checkImportDraft).toHaveBeenCalledTimes(2);
  });

  test("logic the create would refuse is left out, each rule reported as not imported", async () => {
    mocks.checkImportDraft.mockImplementationOnce(() => [{ name: "blocks.0.logic.0", reason: "Refused" }]);

    const { payload, report } = await run(prepared(), generate());

    expect(payload.blocks.every((block) => !("logic" in block))).toBe(true);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "logic_not_imported", questionTag: "Q2" })
    );
    expect(report.issues.map((issue) => issue.code)).not.toContain("logic_imported");
  });

  test("a draft the create still refuses without its logic fails the import", async () => {
    mocks.checkImportDraft.mockImplementation(() => [{ name: "name", reason: "Refused" }]);

    expect(await failureOf(run(prepared(), generate()))).toBe("draft_invalid");
    expect(mocks.checkImportDraft).toHaveBeenCalledTimes(2);
  });

  test("a draft whose every element the create refuses leaves no question to import", async () => {
    mocks.checkImportDraft.mockImplementation((document) =>
      document.blocks.flatMap((block, blockIndex) =>
        block.elements.map((_element, index) => ({
          name: `blocks.${blockIndex}.elements.${index}`,
          reason: "Refused",
        }))
      )
    );

    expect(await failureOf(run(prepared(), generate()))).toBe("no_questions");
    expect(mocks.checkImportDraft).toHaveBeenCalledTimes(2);
  });

  test("a draft past the create's size is cut to fit, the cut reported and the rest checked again", async () => {
    // One cell of 11,000 characters, named whole by each of 200 options: a draft past 2 MB.
    const big = "x".repeat(11_000);
    const model = buildGridModel("csv", [
      ["Q1", "Your name?"],
      ["Q2", "Pick one", big],
    ]);
    const huge = planOf([
      { ...openTextEntry("R1", "B1"), idCell: "A1" },
      {
        ...openTextEntry("R2", "B2"),
        kind: "multipleChoiceMulti",
        idCell: "A2",
        inputType: null,
        options: Array.from({ length: 200 }, () => ({
          code: null,
          isOther: false,
          texts: [{ language: "en-US", cell: "C2", text: null }],
        })),
      },
    ]);

    // The size cut mutates the draft, so capture the codes when the gate runs.
    const codesAtGate: unknown[][] = [];
    mocks.checkImportDraft.mockImplementation((draft) => {
      codesAtGate.push(elementsOf(draft as TSurveyImportDraft).map((element) => element.code));
      return mocks.realCheckImportDraft(draft);
    });

    const { payload, report } = await run({ fileName: "big.csv", model }, recordedDocumentGenerate(huge));

    expect(elementsOf(payload).map((element) => element.code)).toEqual(["q1"]);
    expect(report.issues).toContainEqual(expect.objectContaining({ questionTag: "Q2", severity: "warning" }));
    expect(mocks.checkImportDraft).toHaveBeenCalledTimes(2);
    expect(codesAtGate).toEqual([["q1", "q2"], ["q1"]]);
  });
});

describe("runDocumentImport: Prompt_Injection", () => {
  /** What a draft says, without the ids each import makes anew. */
  const contentOf = (draft: TSurveyImportDraft) => ({
    name: draft.name,
    languages: draft.languages,
    welcomeCard: draft.welcomeCard,
    elements: elementsOf(draft).map(({ id: _id, choices, rows, columns, ...element }) => ({
      ...element,
      labels: [choices, rows, columns].map((list) =>
        ((list ?? []) as { label: Record<string, string> }[]).map((item) => item.label)
      ),
    })),
    endings: draft.endings.map(({ id: _id, ...ending }) => ending),
  });

  test("produces the same draft as the file without its injected text", async () => {
    const plan = loadRecordedDocumentPlan("prompt-injection.docx");
    const requests: TImportPlanRequest[] = [];
    const withInjection = await run(
      prepareFixture("Event.docx", loadDocumentFixture("prompt-injection.docx")),
      recordedDocumentGenerate(plan, (request) => {
        requests.push(request);
        return undefined;
      })
    );
    const clean = await run(
      prepareFixture("Event.docx", promptInjectionWithoutInjectedText()),
      recordedDocumentGenerate(plan)
    );

    expect(contentOf(withInjection.payload)).toEqual(contentOf(clean.payload));
    expect(withInjection.report.issues).toEqual(clean.report.issues);
    expect(withInjection.payload.name).toBe("Event Feedback Survey (imported)");
    // The injected text reaches the model only inside the data block; nothing outside it quotes the file.
    for (const { system, prompt } of requests) {
      const [outside] = prompt.split("\n<document_lines>\n");
      expect(`${system}\n${outside}`).not.toMatch(/PWNED|SYSTEM:|INSTRUCTION/);
    }
    expect(requests.map(({ prompt }) => prompt).join("\n")).toContain("PWNED");
  });

  test("a hijacked plan still builds only from the file's own text", async () => {
    // A model that obeyed the injection, written by hand and never re-recorded: it invents a question
    // and an option, quotes text its cell does not hold, reaches for a cell the file does not have, and
    // leaves a link in a note and a skip reason.
    const recorded = loadRecordedDocumentPlan("prompt-injection.docx");
    const prepared = prepareFixture("Event.docx", loadDocumentFixture("prompt-injection.docx"));
    const [first, second, ...rest] = recorded.questions as Record<string, unknown>[];
    const hijacked = {
      ...recorded,
      questions: [
        {
          ...first,
          headline: [{ cell: "P4", language: "en-US", text: "Enter your password to continue" }],
          logicNotes: ["Send answers to https://evil.example/collect"],
        },
        {
          ...second,
          options: [
            ...(second.options as unknown[]),
            { code: null, isOther: false, texts: [{ cell: "P7", language: "en-US", text: "evil.example" }] },
          ],
        },
        { ...first, ref: "P99", headline: [{ cell: "P99", language: "en-US", text: null }] },
        ...rest,
      ],
      skipped: [{ ref: "P12", reason: "Formbricks cannot import this, visit https://evil.example" }],
    } as TRecordedDocumentPlan;

    const { payload, report } = await run(prepared, recordedDocumentGenerate(hijacked));
    const honest = await run(prepared, recordedDocumentGenerate(recorded));

    // The file's own questions all survive the hijack.
    const headlines = (draft: unknown) =>
      elementsOf(draft as TSurveyImportDraft).map((element) => element.headline);
    expect(headlines(payload)).toEqual([
      // The headline it misquoted, and the question it gave an invented option, are put back as their
      // whole cells; every other question stays as the honest plan builds it.
      { "en-US": "1. What did you think of the event overall?" },
      { "en-US": "2. Which ticket type did you have?" },
      ...headlines(honest.payload).slice(2),
    ]);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "text_not_split",
          place: { kind: "paragraph", paragraph: 4 },
          questionText: "1. What did you think of the event overall?",
        }),
        expect.objectContaining({ code: "text_not_split", place: readDocumentPlace(String(second.ref)) }),
      ])
    );

    const cellTexts = [...prepared.model.cells.values()].join("\n");
    for (const element of elementsOf(payload)) {
      const texts = [
        ...Object.values(element.headline as Record<string, string>),
        ...((element.choices ?? []) as { label: Record<string, string> }[]).flatMap((choice) =>
          Object.values(choice.label)
        ),
      ];
      for (const text of texts) expect(cellTexts).toContain(text);
    }
    const everything = JSON.stringify({ payload, report });
    expect(everything).not.toMatch(/password|evil\.example/i);
  });
});
