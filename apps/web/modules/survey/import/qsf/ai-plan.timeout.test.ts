import { afterEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { toError } from "@/lib/utils/to-error";
import { SurveyImportTimeoutError } from "../core/errors";
import {
  SURVEY_IMPORT_AI_CALL_TIMEOUT_MS,
  SURVEY_IMPORT_ASSEMBLY_RESERVE_MS,
  SURVEY_IMPORT_MIN_CALL_TIMEOUT_MS,
} from "../limits";
import { plan, prepare, tooLong } from "./__fixtures__/plan-helpers";
import {
  loadRecordedPlan,
  recordedGenerate,
  refsInPrompt,
  timedGenerate,
} from "./__fixtures__/recorded-plans";
import { type TQsfPlanGenerate, planQsfImport } from "./ai-plan";

describe("planQsfImport", () => {
  test("lets a quota failure through unwrapped, and cancels the calls running beside it", async () => {
    // A Retry-After past the call's 45 s: not waited out.
    const quota = new TooManyRequestsError("ai_quota_exceeded", 60);
    const siblings: AbortSignal[] = [];
    let calls = 0;
    const generate: TQsfPlanGenerate = (request) => {
      calls += 1;
      if (calls === 1) return Promise.reject(quota);
      siblings.push(request.abortSignal);
      return new Promise((_resolve, reject) =>
        request.abortSignal.addEventListener("abort", () => reject(toError(request.abortSignal.reason)), {
          once: true,
        })
      );
    };

    await expect(plan("large-150.qsf", generate)).rejects.toBe(quota);
    expect(siblings.length).toBeGreaterThan(0);
    expect(siblings.every((signal) => signal.aborted)).toBe(true);
  });

  test("ends in the import's timeout only when the calls ran out of time before any question was planned", async () => {
    const generate = vi.fn<TQsfPlanGenerate>(() =>
      Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))
    );

    await expect(plan("simple.qsf", generate)).rejects.toBeInstanceOf(SurveyImportTimeoutError);
    // The chunk, then its two halves: a timed-out call is split like one that ran out of tokens.
    expect(generate).toHaveBeenCalledTimes(3);
  });

  test("lets the import's own abort through as is, for the route to classify", async () => {
    const controller = new AbortController();
    const generate: TQsfPlanGenerate = (request) =>
      new Promise((_resolve, reject) => {
        request.abortSignal.addEventListener("abort", () => reject(toError(request.abortSignal.reason)), {
          once: true,
        });
        controller.abort(new DOMException("Stopped", "AbortError"));
      });

    const error = await plan("simple.qsf", generate, { signal: controller.signal }).catch(
      (caught: unknown) => caught
    );

    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  test("lets an AbortError through when the import itself was stopped, not as a timeout", async () => {
    const controller = new AbortController();
    const generate = vi.fn<TQsfPlanGenerate>(() => {
      controller.abort(new DOMException("Stopped", "AbortError"));
      return Promise.reject(new DOMException("Delay was aborted", "AbortError"));
    });

    const error = await plan("simple.qsf", generate, { signal: controller.signal }).catch(
      (caught: unknown) => caught
    );

    expect((error as DOMException).name).toBe("AbortError");
    expect((error as DOMException).message).toBe("Delay was aborted");
    // Not split: the import is over.
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test("never sends a call with less time than one needs, and ends in the import's timeout", async () => {
    const generate = vi.fn<TQsfPlanGenerate>(recordedGenerate(loadRecordedPlan("simple.qsf")));

    // 9.9 s to the deadline, 5 s kept for assembly: 4.9 s for the call, under the minimum. Nothing
    // was planned because time ran out, so to the user the import took too long.
    await expect(plan("simple.qsf", generate, { deadlineInMs: 9_900 })).rejects.toBeInstanceOf(
      SurveyImportTimeoutError
    );
    expect(generate).not.toHaveBeenCalled();
  });

  test("does not call it a timeout when the calls ran out, not the time", async () => {
    const generate = vi.fn<TQsfPlanGenerate>(() => Promise.reject(tooLong()));

    const result = await plan("simple.qsf", generate);

    // The chunk, its halves and the retry round, every one too long: out of calls, with time to spare.
    expect(result.plan.questions.size).toBe(0);
    expect(result.issues.map((issue) => issue.params?.cause)).not.toContain("ai_timeout");
  });

  test.each([45_000, 135_000])(
    "clips a %i ms call budget to the remaining deadline",
    async (callTimeoutMs) => {
      const hostile = loadRecordedPlan("hostile");
      const timeouts: number[] = [];
      const generate: TQsfPlanGenerate = (request) => {
        timeouts.push(request.timeout);
        return Promise.resolve({ object: hostile });
      };

      // 20 s left, 5 s of which are kept for assembly.
      await plan("simple.qsf", generate, { deadlineInMs: 20_000, callTimeoutMs });

      expect(timeouts).toHaveLength(2);
      for (const timeout of timeouts) {
        expect(timeout).toBeLessThanOrEqual(15_000);
        expect(timeout).toBeGreaterThan(14_000);
      }
    }
  );

  test("skips the retry when no time is left for it, dropping what failed", async () => {
    // 10.4 s to the deadline, 5 s kept for assembly: the first call gets 5.4 s and takes 0.5 s of it,
    // so the retry would get under the 5 s a call needs. The first call leaves QID1 and QID2 out.
    const recorded = loadRecordedPlan("simple.qsf");
    const partial = {
      ...recorded,
      questions: recorded.questions.filter((entry) => entry.ref !== "QID1" && entry.ref !== "QID2"),
    };
    const generate = vi.fn<TQsfPlanGenerate>(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return recordedGenerate(partial)(request);
    });

    const result = await plan("simple.qsf", generate, { deadlineInMs: 10_400 });

    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.plan.questions.size).toBe(3);
    expect([...result.plan.failures.keys()]).toEqual(["QID1", "QID2"]);
    expect(result.issues.map((issue) => issue.params?.cause)).toEqual(["ai_budget", "ai_budget"]);
  });

  test("sizes the timeout of each half of a split when it starts, so the halves cannot pass the deadline", async () => {
    const timeouts: number[] = [];
    const recorded = recordedGenerate(loadRecordedPlan("simple.qsf"));
    const generate: TQsfPlanGenerate = async (request) => {
      timeouts.push(request.timeout);
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (timeouts.length === 1) throw tooLong();
      return recorded(request);
    };

    // 5.8 s for the first call, and over the 5 s minimum for each half after it.
    await plan("simple.qsf", generate, { deadlineInMs: 10_800 });

    expect(timeouts).toHaveLength(3);
    // The halves run side by side after the chunk, each with what is left, not the chunk's budget again.
    expect(timeouts[1]).toBeLessThanOrEqual(timeouts[0] - 250);
    expect(timeouts[2]).toBeLessThanOrEqual(timeouts[0] - 250);
  });
});

describe("planQsfImport with a model that takes time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Plan large-150 against a model on fake timers, running the clock until the plan settles. */
  const planTimed = async (
    latencyFor: (refs: string[]) => number,
    edit: (refs: string[], object: unknown) => unknown = (_refs, object) => object,
    timedOut?: () => Error
  ) => {
    const { survey, texts } = await prepare("large-150.qsf");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    const requests: { refs: string[]; timeout: number; at: number }[] = [];
    const timedAnswer = timedGenerate(loadRecordedPlan("large-150.qsf"), latencyFor, timedOut);
    const timed: TQsfPlanGenerate = async (request) => {
      const answer = await timedAnswer(request);
      return { ...answer, object: edit(refsInPrompt(request.prompt), answer.object) };
    };
    const startedAt = performance.now();
    const deadline = startedAt + 120_000;
    const settled = planQsfImport({
      survey,
      texts,
      generate: (request) => {
        requests.push({
          refs: refsInPrompt(request.prompt),
          timeout: request.timeout,
          at: performance.now() - startedAt,
        });
        return timed(request);
      },
      signal: new AbortController().signal,
      deadline,
    }).then(
      (result) => ({ result, error: null, elapsed: performance.now() - startedAt }),
      (error: unknown) => ({ result: null, error, elapsed: performance.now() - startedAt })
    );
    await vi.advanceTimersByTimeAsync(130_000);
    return { ...(await settled), requests };
  };

  test("plans 150 questions inside the deadline at the slow end of the model's speed, retry round included", async () => {
    // 31 s a call, the slow end for a 1,400-token chunk; the first wave leaves QID1 out, so it goes to
    // the retry round. Two waves of four, then the retry: about 93 s.
    let firstWave = true;
    const { result, error, elapsed, requests } = await planTimed(
      () => 31_000,
      (refs, object) => {
        if (!firstWave || !refs.includes("QID1")) return object;
        firstWave = false;
        const generatedPlan = object as { questions: { ref: string }[] };
        return {
          ...generatedPlan,
          questions: generatedPlan.questions.filter((entry) => entry.ref !== "QID1"),
        };
      }
    );

    expect(error).toBeNull();
    expect(result?.plan.questions.size).toBe(150);
    expect(requests).toHaveLength(9);
    expect(elapsed).toBeLessThanOrEqual(120_000 - SURVEY_IMPORT_ASSEMBLY_RESERVE_MS);
  });

  test("splits a chunk whose call ran past its timeout and plans its halves, instead of failing", async () => {
    // The first chunk's call stalls; every other call, its halves included, takes 20 s.
    const { result, error, requests } = await planTimed((refs) =>
      refs.includes("QID1") && refs.length === 20 ? Infinity : 20_000
    );

    expect(error).toBeNull();
    expect(result?.plan.questions.size).toBe(150);
    expect(result?.plan.failures.size).toBe(0);
    // Eight chunks and two halves; the halves start once the stalled call has timed out.
    expect(requests.map((request) => request.refs.length)).toEqual([20, 20, 20, 20, 20, 20, 20, 10, 10, 10]);
    expect(
      requests.slice(0, 8).every((request) => request.timeout === SURVEY_IMPORT_AI_CALL_TIMEOUT_MS)
    ).toBe(true);
    expect(requests.slice(8).every((request) => request.at >= SURVEY_IMPORT_AI_CALL_TIMEOUT_MS)).toBe(true);
  });

  test("treats a timeout that fires during the SDK's retry backoff, an AbortError, as the call's timeout", async () => {
    // The AI SDK rejects with its backoff delay's AbortError when the call's timeout fires between
    // retries (seen with a 503 and ai@6): the import's own signal has not fired, so it is a timeout.
    const { result, error, requests } = await planTimed(
      (refs) => (refs.includes("QID1") && refs.length === 20 ? Infinity : 20_000),
      undefined,
      () => new DOMException("Delay was aborted", "AbortError")
    );

    expect(error).toBeNull();
    expect(result?.plan.questions.size).toBe(150);
    expect(requests.map((request) => request.refs.length).slice(-2)).toEqual([10, 10]);
  });

  test("drops the questions whose halves time out too, as ai_timeout, and keeps the rest", async () => {
    const { result, error } = await planTimed((refs) => (refs.includes("QID1") ? Infinity : 20_000));

    expect(error).toBeNull();
    // The first chunk's second half (QID11–QID20) answered; its first half timed out again.
    const timedOutRefs = Array.from({ length: 10 }, (_, index) => `QID${index + 1}`);
    expect(result?.plan.questions.size).toBe(140);
    expect(result?.plan.failures.size).toBe(timedOutRefs.length);
    expect(result?.issues).toHaveLength(timedOutRefs.length);
    for (const ref of timedOutRefs) {
      expect(result?.plan.failures.get(ref)).toEqual(["ai_timeout"]);
      expect(result?.issues).toContainEqual(
        expect.objectContaining({ questionRef: ref, params: { cause: "ai_timeout" } })
      );
      expect(result?.plan.questions.has(ref)).toBe(false);
    }
  });

  test("never runs a call past the deadline: late calls get what is left, and what time ran out on is dropped", async () => {
    // Every whole chunk stalls and every half takes 20 s, so the halves queue up against the deadline.
    const { result, error, requests, elapsed } = await planTimed((refs) =>
      refs.length === 20 ? Infinity : 20_000
    );
    const lastMoment = 120_000 - SURVEY_IMPORT_ASSEMBLY_RESERVE_MS;

    expect(error).toBeNull();
    const planned = result?.plan.questions.size ?? 0;
    expect(planned).toBeGreaterThan(0);
    expect(planned).toBeLessThan(150);
    expect(result?.issues).toHaveLength(150 - planned);
    expect(
      result?.issues.every((issue) => ["ai_timeout", "ai_budget"].includes(String(issue.params?.cause)))
    ).toBe(true);
    expect(requests.some((request) => request.timeout < SURVEY_IMPORT_AI_CALL_TIMEOUT_MS)).toBe(true);
    // A call too short to come back with a plan is never sent; its questions are dropped instead.
    expect(requests.every((request) => request.timeout >= SURVEY_IMPORT_MIN_CALL_TIMEOUT_MS)).toBe(true);
    for (const request of requests) expect(request.at + request.timeout).toBeLessThanOrEqual(lastMoment);
    expect(elapsed).toBeLessThanOrEqual(lastMoment);
  });

  test("ends in the import's timeout when every call stalls, inside the deadline", async () => {
    const { result, error, elapsed, requests } = await planTimed(() => Infinity);

    expect(result).toBeNull();
    expect(error).toBeInstanceOf(SurveyImportTimeoutError);
    expect(elapsed).toBeLessThanOrEqual(120_000 - SURVEY_IMPORT_ASSEMBLY_RESERVE_MS);
    for (const request of requests) {
      expect(request.at + request.timeout).toBeLessThanOrEqual(120_000 - SURVEY_IMPORT_ASSEMBLY_RESERVE_MS);
    }
  });
});
