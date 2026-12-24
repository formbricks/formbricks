import { NoObjectGeneratedError } from "ai";
import { describe, expect, test, vi } from "vitest";
import { AIOutputTokenLimitError } from "@formbricks/ai";
import { SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL } from "../limits";
import { buildOversizedLogicQsf } from "./__fixtures__/oversized-logic";
import { plan, planSurvey, tooLong } from "./__fixtures__/plan-helpers";
import {
  answerAsMultipleChoice,
  loadRecordedPlan,
  recordedGenerate,
  refsInPrompt,
} from "./__fixtures__/recorded-plans";
import { QSF_MAX_AI_CALLS, QSF_MAX_OUTPUT_TOKENS, type TQsfPlanGenerate } from "./ai-plan";

describe("planQsfImport", () => {
  test("splits a chunk that ran out of output tokens and asks for each half", async () => {
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    const sizes: number[] = [];
    const generate: TQsfPlanGenerate = async (request) => {
      sizes.push(refsInPrompt(request.prompt).length);
      if (sizes.length === 1) throw tooLong();
      return recorded(request);
    };

    const result = await plan("simple.qsf", generate);

    expect(sizes).toEqual([5, 3, 2]);
    expect(result.plan.questions.size).toBe(5);
  });

  test("retries a half that still did not fit with the other failing questions, once", async () => {
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    const calls: string[][] = [];
    const generate: TQsfPlanGenerate = async (request) => {
      const refs = refsInPrompt(request.prompt);
      calls.push(refs);
      if (calls.length <= 2) throw tooLong();
      return recorded(request);
    };

    const result = await plan("simple.qsf", generate);

    // The chunk, its first half (too long again: not split twice), its second half, then the retry.
    expect(calls).toEqual([
      ["QID1", "QID2", "QID3", "QID4", "QID5"],
      ["QID1", "QID2", "QID3"],
      ["QID4", "QID5"],
      ["QID1", "QID2", "QID3"],
    ]);
    expect(result.plan.questions.size).toBe(5);
  });

  test("retries the questions a hostile plan got wrong, telling the model why", async () => {
    const hostile = loadRecordedPlan("hostile");
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    const prompts: string[] = [];
    const generate: TQsfPlanGenerate = async (request) => {
      prompts.push(request.prompt);
      return prompts.length === 1 ? { object: hostile } : recorded(request);
    };

    const result = await plan("simple.qsf", generate);

    expect(prompts).toHaveLength(2);
    expect(refsInPrompt(prompts[1])).toEqual(["QID1", "QID2", "QID3", "QID4", "QID5"]);
    expect(prompts[1]).toContain("- QID2: its type is not allowed");
    expect(prompts[1]).toContain("- QID3: a key it used belongs to no option of this question");
    expect(result.plan.questions.size).toBe(5);
    expect(result.issues).toEqual([]);
  });

  test("drops what is still wrong after the retry, and no report line carries the plan's links", async () => {
    const hostile = loadRecordedPlan("hostile");

    const result = await plan("simple.qsf", () => Promise.resolve({ object: hostile }));

    expect(result.calls).toBe(2);
    expect(result.plan.questions.size).toBe(0);
    expect(result.issues.map((issue) => issue.params?.cause)).toEqual(Array(5).fill("plan_invalid"));
    expect(JSON.stringify(result.issues)).not.toMatch(/https?:|evil/);
  });

  test("counts the tokens of calls that failed, from their counts and never their text", async () => {
    const calls: number[] = [];
    const generate: TQsfPlanGenerate = () => {
      calls.push(calls.length);
      if (calls.length === 1)
        return Promise.reject(
          new AIOutputTokenLimitError({
            maxOutputTokens: SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL,
            reasoningTokens: 6000,
          })
        );
      if (calls.length === 2) {
        return Promise.reject(
          new NoObjectGeneratedError({
            response: { id: "r", timestamp: new Date(), modelId: "m" },
            usage: { inputTokens: 900, outputTokens: 1234 } as never,
            finishReason: "stop",
          })
        );
      }
      return Promise.resolve({
        object: { questions: [], skipped: [], pages: [] },
        usage: { inputTokens: 100, outputTokens: 10 },
      });
    };

    const result = await plan("simple.qsf", generate);

    // The chunk ran out of its whole budget (reasoning included), its first half failed the schema, the
    // rest answered with nothing: 10 tokens a call.
    expect(result.usage.outputTokens).toBe(
      SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL + 1234 + 10 * (result.calls - 2)
    );
    expect(result.usage.inputTokens).toBe(900 + 100 * (result.calls - 2));
  });

  test("counts a call that ran out of tokens without saying how many as its whole budget", async () => {
    let calls = 0;
    const generate: TQsfPlanGenerate = () => {
      calls += 1;
      return Promise.reject(new AIOutputTokenLimitError({}));
    };

    const result = await plan("legacy-object-payload.qsf", generate);

    expect(result.usage.outputTokens).toBe(calls * SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL);
  });

  test("retries a chunk whose output did not match the schema", async () => {
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    let calls = 0;
    const generate: TQsfPlanGenerate = async (request) => {
      calls += 1;
      if (calls === 1) {
        throw new NoObjectGeneratedError({
          response: { id: "r", timestamp: new Date(), modelId: "m" },
          usage: {} as never,
          finishReason: "stop",
        });
      }
      return recorded(request);
    };

    const result = await plan("simple.qsf", generate);

    expect(calls).toBe(2);
    expect(result.plan.questions.size).toBe(5);
  });

  test("never makes more calls than the cap, and drops what is left instead of failing", async () => {
    // Out of tokens after a hundred, so the output budget is not what stops it.
    const generate = vi.fn<TQsfPlanGenerate>(() =>
      Promise.reject(
        new AIOutputTokenLimitError({
          maxOutputTokens: SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL,
          outputTokens: 100,
        })
      )
    );

    const result = await plan("large-150.qsf", generate);

    // Eight chunks: 3 × 8 + 2 = 26 calls, every one of them too long.
    expect(generate).toHaveBeenCalledTimes(26);
    expect(result.calls).toBe(26);
    expect(result.plan.questions.size).toBe(0);
    // What the retry round could not ask for is dropped as unplanned, not failed.
    expect(result.issues).toHaveLength(150);
    expect(result.issues.map((issue) => issue.params?.cause)).toContain("ai_budget");
  });

  describe("a survey at the question limit with two rules on every question", () => {
    const logicHeavy = () =>
      buildOversizedLogicQsf({ groups: 1, conditions: 1, skipRules: 1, branches: false, valueLength: 10 });

    test("plans every question within the cap", async () => {
      const result = await planSurvey(logicHeavy(), vi.fn(answerAsMultipleChoice));

      expect(result.plan.questions.size).toBe(200);
      expect(result.calls).toBeLessThanOrEqual(QSF_MAX_AI_CALLS);
    });

    test("still plans every question when every chunk has to be split", async () => {
      const asked = new Set<string>();
      const generate = vi.fn<TQsfPlanGenerate>(async (request) => {
        // The first ask of each chunk runs out of tokens; its halves fit.
        const key = refsInPrompt(request.prompt)[0];
        const isWholeChunk = !asked.has(key);
        for (const ref of refsInPrompt(request.prompt)) asked.add(ref);
        if (isWholeChunk && refsInPrompt(request.prompt).length > 1) throw tooLong();
        return answerAsMultipleChoice(request);
      });

      const result = await planSurvey(logicHeavy(), generate);

      expect(result.plan.questions.size).toBe(200);
      expect(result.plan.failures.size).toBe(0);
      expect(result.calls).toBeLessThanOrEqual(QSF_MAX_AI_CALLS);
      // Each chunk asked once whole and once per half.
      expect(result.calls % 3).toBe(0);
    });
  });

  test("sizes the ceilings from the reader's limits", () => {
    // 200 questions on 200 pages, three rules described on each: 200 × (70 + 10 + 2 × 3 × 45) =
    // 70,000 tokens in 1,400-token chunks, 50 of them.
    expect(QSF_MAX_AI_CALLS).toBe(152);
    expect(QSF_MAX_OUTPUT_TOKENS).toBe((2 * 50 + 2) * SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL);
  });

  test("stops calling once the import's output tokens are spent, dropping the rest", async () => {
    const generate = vi.fn<TQsfPlanGenerate>(() => Promise.reject(tooLong()));

    const result = await plan("large-150.qsf", generate);

    // Eight chunks: (2 × 8 + 2) × the per-call budget, eighteen calls that use all of theirs, before the call
    // cap of 26. At most the three other calls already in flight run past it.
    expect(generate.mock.calls.length).toBeLessThanOrEqual(18 + 3);
    expect(result.usage.outputTokens).toBeLessThanOrEqual(21 * SURVEY_IMPORT_AI_MAX_OUTPUT_TOKENS_PER_CALL);
    expect(result.issues.map((issue) => issue.params?.cause)).toContain("ai_budget");
  });
});
