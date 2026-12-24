import { failureOf, openTextEntry, planOf, run } from "./__mocks__/pipeline-setup";
import { describe, expect, test, vi } from "vitest";
import type { TImportPlanGenerate } from "../core/ai-plan";
import { SURVEY_IMPORT_MAX_QUESTIONS } from "../limits";
import { linesInPrompt, planForLines, recordedDocumentGenerate } from "./__fixtures__/recorded-plans";
import { chunkDocumentLines } from "./chunks";
import { buildGridModel } from "./model";

const listOf = (count: number) => ({
  fileName: "many.csv",
  model: buildGridModel(
    "csv",
    Array.from({ length: count }, (_, index) => [`Q${index + 1}`])
  ),
});
const plannedAll = (count: number) =>
  planOf(Array.from({ length: count }, (_, index) => openTextEntry(`R${index + 1}`, `A${index + 1}`)));

describe("runDocumentImport: lines no call answered for", () => {
  /** Answers the first call; every later one, the retry's included, comes back unreadable. */
  const firstCallOnly = (generate: TImportPlanGenerate): TImportPlanGenerate => {
    let calls = 0;
    return (request) => (calls++ === 0 ? generate(request) : Promise.resolve({ object: {} }));
  };
  const firstChunkOf = (file: ReturnType<typeof listOf>) =>
    chunkDocumentLines(
      file.model,
      file.model.lines.map((line) => line.key)
    )[0].length;

  test("a draft that may be missing questions says so first, with how many lines were never read", async () => {
    const lines = 150;
    const file = listOf(lines);
    const answered = firstChunkOf(file);
    expect(answered).toBeLessThan(lines);

    const { report } = await run(file, firstCallOnly(recordedDocumentGenerate(plannedAll(lines))));

    expect(report.summary.questions).toBe(answered);
    expect(report.issues[0]).toEqual({
      code: "lines_unread",
      severity: "warning",
      params: { count: lines - answered },
    });
  });

  test(`a file whose unread lines could take it past ${SURVEY_IMPORT_MAX_QUESTIONS} questions is refused, to be tried again, not imported short`, async () => {
    const lines = SURVEY_IMPORT_MAX_QUESTIONS + 50;
    const file = listOf(lines);
    expect(firstChunkOf(file)).toBeLessThan(SURVEY_IMPORT_MAX_QUESTIONS);

    // Not "too many questions": the lines unread may be options and notes, and another try may read them.
    expect(await failureOf(run(file, firstCallOnly(recordedDocumentGenerate(plannedAll(lines)))))).toBe(
      "partly_unread"
    );
  });

  test("a file every call answered for says nothing of unread lines", async () => {
    const { report } = await run(listOf(20), recordedDocumentGenerate(plannedAll(20)));

    expect(report.issues.map((issue) => issue.code)).not.toContain("lines_unread");
  });
});

describe("runDocumentImport: the AI ceiling", () => {
  test(`a plan of more than ${SURVEY_IMPORT_MAX_QUESTIONS} questions fails without a draft; exactly that many is imported`, async () => {
    const over = SURVEY_IMPORT_MAX_QUESTIONS + 1;
    expect(await failureOf(run(listOf(over), recordedDocumentGenerate(plannedAll(over))))).toBe(
      "too_many_questions"
    );

    const { report } = await run(
      listOf(SURVEY_IMPORT_MAX_QUESTIONS),
      recordedDocumentGenerate(plannedAll(SURVEY_IMPORT_MAX_QUESTIONS))
    );
    expect(report.summary.questions).toBe(SURVEY_IMPORT_MAX_QUESTIONS);
  });

  test("planning stops once its answers hold more questions than the import takes, before the rest is asked", async () => {
    const lines = 4 * SURVEY_IMPORT_MAX_QUESTIONS;
    const file = listOf(lines);
    const chunks = chunkDocumentLines(
      file.model,
      file.model.lines.map((line) => line.key)
    ).length;
    const generate = vi.fn(recordedDocumentGenerate(plannedAll(lines)));

    expect(await failureOf(run(file, generate))).toBe("too_many_questions");
    // Every chunk asked would be `chunks` calls; it stopped once the questions so far passed the ceiling.
    expect(chunks).toBeGreaterThan(4);
    expect(generate.mock.calls.length).toBeLessThan(chunks);
  });

  test("a file at the ceiling is not refused for entries the checks and the retry drop", async () => {
    // Round one places every line as a question, ten of them on a cell their line does not have; the
    // retry skips those ten. Counted before the checks that is 205, past the ceiling; checked, it is 195.
    const real = SURVEY_IMPORT_MAX_QUESTIONS - 5;
    const lines = real + 10;
    const firstRound = planOf(
      Array.from({ length: lines }, (_, index) =>
        openTextEntry(`R${index + 1}`, index < real ? `A${index + 1}` : "Z9999")
      )
    );
    const retry = planOf([], {
      skipped: Array.from({ length: 10 }, (_, index) => ({
        ref: `R${real + index + 1}`,
        reason: "A note, not a question",
      })),
    });
    const file = listOf(lines);
    const chunks = chunkDocumentLines(
      file.model,
      file.model.lines.map((line) => line.key)
    ).length;
    let calls = 0;
    const generate = recordedDocumentGenerate(firstRound, (request) => {
      calls += 1;
      return calls > chunks ? planForLines(retry, linesInPrompt(request.prompt)) : undefined;
    });

    const { report } = await run(file, generate);
    expect(report.summary.questions).toBe(real);
  });

  test("a question asked again on the retry counts once toward the ceiling", async () => {
    const count = Math.ceil(SURVEY_IMPORT_MAX_QUESTIONS * 0.75);
    const valid = plannedAll(count);
    // The first round's answers place every line on a cell the line does not have, which the checks
    // fail; the retry places them right. Counted twice, the same lines would pass the ceiling.
    const wrong = planOf(valid.questions.map((question) => openTextEntry(question.ref, "Z9999")));
    const file = listOf(count);
    const firstRound = chunkDocumentLines(
      file.model,
      file.model.lines.map((line) => line.key)
    ).length;
    let calls = 0;
    const generate = recordedDocumentGenerate(valid, (request) => {
      calls += 1;
      return calls <= firstRound ? planForLines(wrong, linesInPrompt(request.prompt)) : undefined;
    });

    const { report } = await run(file, generate);
    expect(calls).toBeGreaterThan(firstRound);
    expect(report.summary.questions).toBe(count);
  });

  test("a plan with no question in it, every line answered, has nothing to import: a welcome and an ending alone are no survey", async () => {
    const plan = planOf([
      { ...openTextEntry("R1", "A1"), kind: "welcome" },
      { ...openTextEntry("R2", "A2"), kind: "ending" },
    ]);

    expect(await failureOf(run(listOf(2), recordedDocumentGenerate(plan)))).toBe("nothing_importable");
  });

  test("an answer that names no line at all fails as retryable, not as nothing to import", async () => {
    const plan = planOf([]);

    expect(await failureOf(run(listOf(2), recordedDocumentGenerate(plan)))).toBe("no_questions");
  });

  test("a plan that failed on the way stays retryable, even when the retry then leaves the line out", async () => {
    let calls = 0;
    const generate = recordedDocumentGenerate(planOf([]), () => {
      calls += 1;
      // The first answer places R2 and R3 on cells the file doesn't have, which fails both. The retry,
      // asked about those two, skips R3 and leaves R2 out: no failure is left, and nothing is silent.
      return calls === 1
        ? planOf([openTextEntry("R2", "Z8"), openTextEntry("R3", "Z9")], {
            skipped: [{ ref: "R1", reason: "A heading" }],
          })
        : planOf([], { skipped: [{ ref: "R3", reason: "A note" }] });
    });

    expect(await failureOf(run(listOf(3), generate))).toBe("no_questions");
    expect(calls).toBe(2);
  });

  test("a plan whose languages could not be read fails with nothing to import", async () => {
    const plan = planOf([openTextEntry("R1", "A1")], { defaultLanguage: "not a language", languages: [] });

    expect(await failureOf(run(listOf(1), recordedDocumentGenerate(plan)))).toBe("no_questions");
  });
});
