import { APICallError } from "ai";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { toError } from "@/lib/utils/to-error";
import { prepare } from "./__fixtures__/plan-helpers";
import { loadRecordedPlan, recordedGenerate, refsInPrompt } from "./__fixtures__/recorded-plans";
import { QSF_MAX_OUTPUT_TOKENS, type TQsfPlanGenerate, type TQsfPlanRequest, planQsfImport } from "./ai-plan";

describe("planQsfImport retrying a call itself", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const providerError = (statusCode: number) =>
    new APICallError({
      message: "provider failure",
      url: "https://provider.example.com/v1/chat/completions",
      requestBodyValues: {},
      statusCode,
      responseHeaders: {},
    });

  /**
   * Plan simple.qsf (one chunk of five questions) on fake timers, the clock run until it settles.
   * `respond` answers each request; every request is recorded with when it was sent.
   */
  const planRetrying = async (
    respond: (request: TQsfPlanRequest, index: number) => Promise<Awaited<ReturnType<TQsfPlanGenerate>>>,
    options: {
      signal?: AbortSignal;
      abortAt?: { controller: AbortController; ms: number };
      fixture?: string;
      callTimeoutMs?: number;
    } = {}
  ) => {
    const { survey, texts } = await prepare(options.fixture ?? "simple.qsf");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    const startedAt = performance.now();
    const requests: { refs: string[]; timeout: number; maxRetries: number; at: number }[] = [];
    if (options.abortAt) {
      const { controller, ms } = options.abortAt;
      setTimeout(() => controller.abort(new DOMException("Stopped", "AbortError")), ms);
    }
    const settled = planQsfImport({
      survey,
      texts,
      generate: (request) => {
        requests.push({
          refs: refsInPrompt(request.prompt),
          timeout: request.timeout,
          maxRetries: request.maxRetries,
          at: performance.now() - startedAt,
        });
        return respond(request, requests.length - 1);
      },
      signal: options.abortAt?.controller.signal ?? new AbortController().signal,
      deadline: startedAt + (options.callTimeoutMs === undefined ? 120_000 : 360_000),
      callTimeoutMs: options.callTimeoutMs,
    }).then(
      (result) => ({ result, error: null as unknown }),
      (error: unknown) => ({ result: null, error })
    );
    await vi.advanceTimersByTimeAsync(options.callTimeoutMs === undefined ? 130_000 : 370_000);
    return { ...(await settled), requests };
  };

  const answer = recordedGenerate(loadRecordedPlan("simple.qsf"));
  const answerLarge = recordedGenerate(loadRecordedPlan("large-150.qsf"));

  /** Settle after `ms` of fake time, or reject at once when the request's signal aborts. */
  const after = <T>(request: TQsfPlanRequest, ms: number, outcome: () => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        outcome().then(resolve, reject);
      }, ms);
      request.abortSignal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(toError(request.abortSignal.reason));
        },
        { once: true }
      );
    });

  test("lets a 429 through as the quota error when its Retry-After is past the call's time, unsplit", async () => {
    const quota = new TooManyRequestsError("ai_quota_exceeded", 50);

    const { error, requests } = await planRetrying(() => Promise.reject(quota));

    expect(error).toBe(quota);
    expect(requests).toHaveLength(1);
  });

  test.each([45_000, 135_000])("shares a %i ms call budget with retries", async (callTimeoutMs) => {
    const quota = new TooManyRequestsError("ai_quota_exceeded", 3);

    const { result, error, requests } = await planRetrying(
      (request, index) => (index === 0 ? Promise.reject(quota) : answer(request)),
      { callTimeoutMs }
    );

    expect(error).toBeNull();
    expect(result?.plan.questions.size).toBe(5);
    expect(result?.calls).toBe(2);
    expect(requests.map((request) => request.refs.length)).toEqual([5, 5]);
    expect(requests[1].at).toBeGreaterThanOrEqual(3_000);
    // The retry gets what is left of the call's time, and the SDK never retries on its own.
    expect(requests[0].timeout).toBe(callTimeoutMs);
    expect(requests[1].timeout).toBeLessThanOrEqual(callTimeoutMs - 3_000);
    expect(requests.every((request) => request.maxRetries === 0)).toBe(true);
  });

  test("splits a chunk whose 503s outlast the call's time, as a timed-out call", async () => {
    // The whole chunk fails slowly with a 503; its halves answer.
    const { result, error, requests } = await planRetrying((request) =>
      refsInPrompt(request.prompt).length === 5
        ? after(request, 20_000, () => Promise.reject(providerError(503)))
        : answer(request)
    );

    expect(error).toBeNull();
    expect(result?.plan.questions.size).toBe(5);
    // 20 s, a backoff of 1–2 s, 20 s more: too little left for a third, so the call timed out.
    expect(requests.map((request) => request.refs.length)).toEqual([5, 5, 3, 2]);
    expect(requests[1].at).toBeGreaterThanOrEqual(21_000);
  });

  test("drops a chunk as ai_budget when the budget leaves no room to retry its 503, and carries on", async () => {
    // large-150, four calls at a time. The first fails with a 503 after 1 s; the second answers at once
    // but spends the import's whole output budget; the third and fourth answer at 5 s, still in flight
    // when the first would retry.
    const signals: AbortSignal[] = [];
    const { result, error, requests } = await planRetrying(
      (request, index) => {
        signals.push(request.abortSignal);
        if (index === 0) return after(request, 1_000, () => Promise.reject(providerError(503)));
        if (index === 1) {
          return answerLarge(request).then((answered) => ({
            ...answered,
            usage: { inputTokens: 1, outputTokens: 10 * QSF_MAX_OUTPUT_TOKENS },
          }));
        }
        return after(request, 5_000, () => answerLarge(request));
      },
      { fixture: "large-150.qsf" }
    );

    expect(error).toBeNull();
    // The 503's chunk was not retried and no other chunk was asked: the budget was spent.
    expect(requests).toHaveLength(4);
    const firstChunk = requests[0].refs;
    // The calls beside it were not cancelled: their questions are planned.
    expect(signals.some((signal) => signal.aborted)).toBe(false);
    for (const ref of [...requests[2].refs, ...requests[3].refs]) {
      expect(result?.plan.questions.has(ref)).toBe(true);
    }
    const dropped = result?.issues.filter((issue) => issue.params?.cause === "ai_budget") ?? [];
    expect(dropped.map((issue) => issue.questionRef)).toEqual(expect.arrayContaining(firstChunk));
    expect(result?.issues.every((issue) => issue.params?.cause === "ai_budget")).toBe(true);
  });

  test("stops at once when the import is aborted while it waits to retry", async () => {
    const controller = new AbortController();
    const quota = new TooManyRequestsError("ai_quota_exceeded", 10);

    const { error, requests } = await planRetrying(() => Promise.reject(quota), {
      abortAt: { controller, ms: 5_000 },
    });

    expect((error as DOMException).name).toBe("AbortError");
    expect((error as DOMException).message).toBe("Stopped");
    expect(requests).toHaveLength(1);
  });
});
