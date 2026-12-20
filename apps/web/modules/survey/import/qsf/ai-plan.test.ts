import { describe, expect, test } from "vitest";
import {
  SURVEY_IMPORT_AI_CALL_TIMEOUT_MS,
  SURVEY_IMPORT_AI_CHUNK_OUTPUT_TOKENS,
  SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL,
} from "../limits";
import { buildOversizedLogicQsf } from "./__fixtures__/oversized-logic";
import { plan, prepare } from "./__fixtures__/plan-helpers";
import {
  answerAsMultipleChoice,
  loadRecordedPlan,
  recordedGenerate,
  refsInPrompt,
} from "./__fixtures__/recorded-plans";
import { type TQsfPlanGenerate, type TQsfPlanRequest, chunkQuestions, planQsfImport } from "./ai-plan";
import {
  QSF_PROMPT_MAX_CALL_CHARS,
  QSF_PROMPT_MAX_TOTAL_CHARS,
  chooseQsfPromptLimits,
  describeQsfQuestions,
} from "./prompt";
import { readQsf } from "./read-qsf";
import { sanitizeQsfTexts } from "./sanitize-text";

describe("chunkQuestions", () => {
  test("cuts a large survey into chunks of a fixed expected output, as many as it takes", async () => {
    const { survey, texts } = await prepare("large-150.qsf");
    const refs = [...survey.questions.keys()];
    const limits = chooseQsfPromptLimits(survey, refs, texts);
    if (!limits) throw new Error("limits");

    const chunks = chunkQuestions({ survey, texts, limits }, refs);

    // 70 expected tokens a question: 20 to a 1,400-token chunk.
    expect(chunks.map((chunk) => chunk.length)).toEqual([20, 20, 20, 20, 20, 20, 20, 10]);
    expect(chunks.flat()).toEqual(refs);
    expect(SURVEY_IMPORT_AI_CHUNK_OUTPUT_TOKENS).toBeLessThan(
      SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL / 2
    );
  });
});

describe("chunkQuestions and the per-call prompt cap", () => {
  test("cuts by prompt size too, so no call is too large to send", async () => {
    const { survey, texts } = await prepare("large-150.qsf");
    // 35 questions with 40 long choices each: ~6k characters a question, ~210k in all — within the
    // import's budget at the loosest limits, but not in one call.
    const refs = [...survey.questions.keys()].slice(0, 35);
    const plainDefault = new Map(texts.plainDefault);
    for (const ref of refs) {
      const question = survey.questions.get(ref);
      if (!question) continue;
      question.choices = Array.from({ length: 40 }, (_, index) => {
        const key = `c_${ref}_${index}`;
        plainDefault.set(key, "x".repeat(120));
        return { key, textEntry: false, exclusive: false };
      });
    }
    const wideTexts = { ...texts, plainDefault };
    const limits = chooseQsfPromptLimits(survey, refs, wideTexts);
    if (!limits) throw new Error("limits");

    const chunks = chunkQuestions({ survey, texts: wideTexts, limits }, refs);

    expect(limits.options).toBe(40);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(describeQsfQuestions(survey, chunk, wideTexts, limits).length).toBeLessThanOrEqual(
        QSF_PROMPT_MAX_CALL_CHARS - 20_000
      );
    }
  });
});

describe("planQsfImport", () => {
  test(
    "keeps every call and the whole import under the prompt budget, however large the logic",
    { timeout: 60_000 },
    async () => {
      // 200 questions, each with 21 rules of up to 400 conditions on 200-character values, behind a
      // branch just as large: ~67 MB of logic in memory.
      const survey = readQsf(buildOversizedLogicQsf());
      const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
      const sizes: number[] = [];
      const generate: TQsfPlanGenerate = (request) => {
        sizes.push(request.system.length + request.prompt.length);
        // Conditions, rules and operands are cut to the tier's bounds.
        expect(request.prompt).not.toContain("v".repeat(61));
        expect(request.prompt).toContain('"moreConditions"');
        return answerAsMultipleChoice(request);
      };

      const result = await planQsfImport({
        survey,
        texts,
        generate,
        signal: new AbortController().signal,
        deadline: performance.now() + 120_000,
      });

      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(QSF_PROMPT_MAX_CALL_CHARS);
      expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThanOrEqual(QSF_PROMPT_MAX_TOTAL_CHARS);
      expect(result.plan.questions.size).toBe(200);
    }
  );

  test("plans every question of the largest fixture in eight calls, four at a time, summing usage", async () => {
    const requests: TQsfPlanRequest[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const recorded = recordedGenerate(loadRecordedPlan("large-150.qsf"));
    const generate: TQsfPlanGenerate = async (request) => {
      requests.push(request);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      const result = await recorded(request);
      // One provider reports no input count: the sum must not turn into NaN.
      return requests.length === 1
        ? { ...result, usage: { outputTokens: result.usage?.outputTokens } }
        : result;
    };

    const result = await plan("large-150.qsf", generate);

    expect(result.calls).toBe(8);
    expect(maxInFlight).toBe(4);
    expect(result.plan.questions.size).toBe(150);
    expect(result.plan.failures.size).toBe(0);
    expect(Number.isFinite(result.usage.inputTokens) && result.usage.inputTokens > 0).toBe(true);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
    expect(requests.every((request) => request.timeout === SURVEY_IMPORT_AI_CALL_TIMEOUT_MS)).toBe(true);
    expect(
      requests.every((request) => request.maxOutputTokens === SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL)
    ).toBe(true);
  });

  test("skips types Formbricks cannot represent without asking the model about them", async () => {
    const prompts: string[] = [];
    const result = await plan(
      "matrix-slider-ranking.qsf",
      recordedGenerate(loadRecordedPlan("matrix-slider-ranking.qsf"), (request) =>
        prompts.push(request.prompt)
      )
    );

    const asked = prompts.flatMap(refsInPrompt);
    expect(asked).not.toEqual(expect.arrayContaining(["QID9"]));
    expect(asked).not.toContain("QID10");
    expect(asked).not.toContain("QID11");
    expect(result.issues).toEqual(
      expect.arrayContaining([
        {
          code: "question_skipped",
          severity: "info",
          questionTag: "Q9",
          questionRef: "QID9",
          params: { cause: "unsupported_type", qualtricsType: "Timing" },
        },
        {
          code: "question_skipped",
          severity: "warning",
          questionTag: "Q10",
          questionRef: "QID10",
          params: { cause: "unsupported_type", qualtricsType: "CS" },
        },
        {
          code: "question_skipped",
          severity: "warning",
          questionTag: "Q12",
          questionRef: "QID12",
          params: {
            cause: "ai_skipped",
            description: "A ranking of 26 options; Formbricks ranks at most 25.",
          },
        },
      ])
    );
  });

  test("asks the model about a Signature question instead of skipping it for its type", async () => {
    const prompts: string[] = [];
    const result = await plan(
      "signature.qsf",
      recordedGenerate(loadRecordedPlan("signature.qsf"), (request) => prompts.push(request.prompt))
    );

    expect(prompts.flatMap(refsInPrompt)).toEqual(expect.arrayContaining(["QID1", "QID2"]));
    expect(result.issues.filter((issue) => issue.params?.cause === "unsupported_type")).toEqual([]);
    expect(result.plan.failures.size).toBe(0);
  });
});
