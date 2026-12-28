// @vitest-environment happy-dom
import { flushPromises, getConfig, getSurveyState, responseUpdate } from "./__mocks__/response.queue-setup";
import { type Mocked, beforeEach, describe, expect, test, vi } from "vitest";
import { ok } from "@formbricks/types/error-handlers";
import { RESPONSE_ALREADY_FINISHED_ERROR_CODE } from "@formbricks/types/errors";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { ResponseQueue, _syncLocks, delay } from "./response-queue";
import type { QueueConfig } from "./response-queue-state";
import { SurveyState } from "./survey-state";

describe("delay", () => {
  test("resolves after specified ms", async () => {
    const start = Date.now();
    await delay(50);
    expect(Date.now() - start).toBeGreaterThanOrEqual(49); // Using 49 to account for execution time
  });
});

describe("ResponseQueue across instances of one survey", () => {
  // The survey component rebuilds its queue whenever a host callback changes identity, while the send
  // lock is shared per survey. An answer added to the new instance while the old one still held the lock
  // was never sent: the old instance finished with an empty queue and nothing woke the new one, so the
  // ending card stayed on "Sending responses..." for good.
  test("sends an answer added to a newer instance while an older one is mid-request", async () => {
    _syncLocks.clear();
    const state = new SurveyState("s1", { userId: "display1" });
    const first = new ResponseQueue(getConfig({ surveyId: "s1" }), state);
    const second = new ResponseQueue(getConfig({ surveyId: "s1" }), state);
    let finishCreate: () => void = () => {};
    vi.mocked(first.api.createResponse).mockImplementation(
      () => new Promise((resolve) => (finishCreate = () => resolve(ok({ id: "r1", quotaFull: false }))))
    );
    vi.mocked(second.api.updateResponse).mockResolvedValue(ok({ quotaFull: false }));
    vi.mocked(first.api.updateResponse).mockResolvedValue(ok({ quotaFull: false }));

    first.add({ data: { q1: "a" }, hiddenFields: {}, finished: false });
    await flushPromises();
    second.add({ data: { q2: "b" }, hiddenFields: {}, finished: true });
    finishCreate();
    await flushPromises();
    await flushPromises();

    const updates = [
      ...vi.mocked(first.api.updateResponse).mock.calls,
      ...vi.mocked(second.api.updateResponse).mock.calls,
    ];
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toMatchObject({ responseId: "r1", finished: true });
    expect(first.queue).toHaveLength(0);
    expect(second.queue).toHaveLength(0);
  });
});

describe("ResponseQueue without offline persistence", () => {
  // Two answers added in one turn each start a processQueue. Without persistence nothing is awaited
  // before the request flag is set, so the second sees the first in flight and leaves the queue to it.
  // Yielding before the flag let both send the queue head, and each shift() then dropped an unsent answer.
  test("sends each of two answers added in the same tick exactly once, in order", async () => {
    _syncLocks.clear();
    const state = new SurveyState("s-tick", { userId: "display1" });
    state.updateResponseId("r1");
    const queue = new ResponseQueue(getConfig({ surveyId: "s-tick" }), state);
    vi.mocked(queue.api.updateResponse).mockResolvedValue(ok({ quotaFull: false }));

    queue.add({ data: { q1: "a" }, hiddenFields: {}, finished: false });
    queue.add({ data: { q2: "b" }, hiddenFields: {}, finished: true });
    for (let i = 0; i < 5; i++) await flushPromises();

    const sent = vi.mocked(queue.api.updateResponse).mock.calls.map(([update]) => update.data);
    expect(sent).toEqual([{ q1: "a" }, { q2: "b" }]);
    expect(queue.queue).toHaveLength(0);
  });
});

describe("ResponseQueue across displays of one survey", () => {
  // `displayMultiple` shows the same survey again on one page. An answer the first display never managed to
  // send (a failed final submit) must not be sent first by the second, whose own answers would then hit
  // "already finished" and be lost.
  test("a new display starts with an empty queue, the one it was built for keeps sharing", () => {
    _syncLocks.clear();
    const state = new SurveyState("s1", { userId: "display1" });
    const first = new ResponseQueue(getConfig({ surveyId: "s1", displayKey: "1" }), state);
    const rebuilt = new ResponseQueue(getConfig({ surveyId: "s1", displayKey: "1" }), state);
    const next = new ResponseQueue(getConfig({ surveyId: "s1", displayKey: "2" }), state);

    first.queue.push({ data: { q1: "unsent" }, hiddenFields: {}, finished: true });

    expect(rebuilt.queue).toHaveLength(1);
    expect(next.queue).toHaveLength(0);
  });
});

describe("ResponseQueue", () => {
  const createdResponse = { ok: true, data: { id: "newid", quotaFull: false } } as const;
  let surveyState: SurveyState;
  let config: ReturnType<typeof getConfig>;
  let queue: ResponseQueue;
  let apiMock: Mocked<Pick<ResponseQueue["api"], "createResponse" | "updateResponse">>;

  beforeEach(() => {
    surveyState = getSurveyState();
    config = getConfig();
    queue = new ResponseQueue(config, surveyState);
    apiMock = vi.mocked(queue.api);
    vi.clearAllMocks();
    _syncLocks.clear();
  });

  test("constructor initializes properties", () => {
    expect(queue.config).toBe(config);
    expect(queue.api).toBeDefined();
    expect(queue["surveyState"]).toBe(surveyState);
    expect(queue.queue).toEqual([]);
  });

  test("setResponseRecaptchaToken sets token", () => {
    queue.setResponseRecaptchaToken("token123");
    expect(queue["responseRecaptchaToken"]).toBe("token123");
  });

  test("add accumulates response, sets survey state, and processes queue", async () => {
    vi.spyOn(queue, "processQueue").mockImplementation(() => Promise.resolve({ success: true }));
    queue.add(responseUpdate);
    expect(surveyState.accumulateResponse).toHaveBeenCalledWith(responseUpdate);
    expect(config.setSurveyState).toHaveBeenCalledWith(surveyState);
    expect(queue.queue[0]).toBe(responseUpdate);
    expect(queue.processQueue).toHaveBeenCalled();
  });

  test("processQueue sends response and removes from queue on success", async () => {
    queue.queue.push(responseUpdate);
    vi.spyOn(queue, "sendResponse").mockResolvedValue(ok(true));
    await queue.processQueue();
    expect(queue.queue).toHaveLength(0);
    expect(queue["isRequestInProgress"]).toBe(false);
  });

  // These specs keep the real sendResponse()/sendResponseWithRetry() classification+retry path and
  // only mock the lower-level api.updateResponse dependency, so terminal-vs-retryable behavior and
  // the error passthrough are actually exercised. responseId is set so the real update path runs
  // (the ENG-1319 scenario is a PUT update rejected server-side).
  test("processQueue retries and calls onResponseSendingFailed on recaptcha error", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);

    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: {
        code: "internal_server_error",
        message: "An error occurred while sending the response.",
        status: 500,
        details: { code: "recaptcha_verification_failed" },
      },
    });

    await queue.processQueue();
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.RecaptchaError
    );
    expect(queue["isRequestInProgress"]).toBe(false);
  });

  test("a survey closed while the respondent was answering shows its own message, without a retry", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: {
        code: "forbidden",
        message: "This distribution is not accepting responses",
        status: 403,
        details: { code: "survey_closed" },
      },
    });

    await queue.processQueue();

    expect(apiMock.updateResponse).toHaveBeenCalledTimes(1);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.SurveyClosed
    );
  });

  test("processQueue retries and calls onResponseSendingFailed after max attempts", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: {
        code: "internal_server_error",
        message: "An error occurred while sending the response.",
        status: 500,
      },
    });
    await queue.processQueue();
    expect(apiMock.updateResponse).toHaveBeenCalledTimes(config.retryAttempts); // 5xx retried until exhausted
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingError
    );
    expect(queue["isRequestInProgress"]).toBe(false);
  }, 10000);

  test("processQueue does not retry 400 'already finished', drops item, surfaces ResponseAlreadyCompleted", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: {
        code: "bad_request",
        message: "Response is already finished",
        status: 400,
      },
    });

    const result = await queue.processQueue();

    expect(result.success).toBe(false);
    expect(apiMock.updateResponse).toHaveBeenCalledTimes(1); // no exponential-backoff retries
    expect(queue.queue).toHaveLength(0); // dead item dropped so manual Retry can't loop
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseAlreadyCompleted
    );
    expect(queue["isRequestInProgress"]).toBe(false);
  });

  test("processQueue detects already-completed via the stable details.code marker, ignoring message wording", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: {
        code: "bad_request",
        // Deliberately NOT the English "already finished" wording — detection must rely on the marker.
        message: "Réponse déjà terminée",
        status: 400,
        details: { code: RESPONSE_ALREADY_FINISHED_ERROR_CODE },
      },
    });

    await queue.processQueue();

    expect(apiMock.updateResponse).toHaveBeenCalledTimes(1);
    expect(queue.queue).toHaveLength(0);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseAlreadyCompleted
    );
  });

  test("processQueue treats 409 as already-completed and drops the item", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: { code: "bad_request", message: "conflict", status: 409 },
    });

    await queue.processQueue();

    expect(apiMock.updateResponse).toHaveBeenCalledTimes(1);
    expect(queue.queue).toHaveLength(0);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseAlreadyCompleted
    );
  });

  test("processQueue drops other 4xx client errors without retry and surfaces a non-retryable code", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: { code: "bad_request", message: "Validation failed", status: 400 },
    });

    await queue.processQueue();

    expect(apiMock.updateResponse).toHaveBeenCalledTimes(1);
    expect(queue.queue).toHaveLength(0);
    // Non-retryable code (dropped item) — NOT ResponseSendingError, which would render a dead Retry CTA.
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingErrorPermanent
    );
  });

  test("processQueue keeps retrying 404 (not treated as terminal) and leaves item in queue", async () => {
    surveyState.responseId = "resp1";
    queue.queue.push(responseUpdate);
    apiMock.updateResponse.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Response not found", status: 404 },
    });

    await queue.processQueue();

    expect(apiMock.updateResponse).toHaveBeenCalledTimes(config.retryAttempts); // retried, not dropped on first 4xx
    expect(queue.queue).toHaveLength(1);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingError
    );
  }, 10000);

  test("processQueue calls onResponseSendingFinished if finished", async () => {
    queue.queue.push({ ...responseUpdate, finished: true });
    vi.spyOn(queue, "sendResponse").mockResolvedValue(ok(true));
    await queue.processQueue();
    expect(config.onResponseSendingFinished).toHaveBeenCalled();
  });

  test("sendResponse calls updateResponse if responseId exists", async () => {
    surveyState.responseId = "resp1";
    apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    const result = await queue.sendResponse(responseUpdate);
    expect(apiMock.updateResponse).toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });

  test("sendResponse calls createResponse if no responseId, updates responseId", async () => {
    apiMock.createResponse.mockResolvedValue(createdResponse);
    const result = await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenCalled();
    expect(surveyState.updateResponseId).toHaveBeenCalledWith("newid");
    expect(surveyState.disableBootstrapResponseCreate).toHaveBeenCalled();
    expect(config.setSurveyState).toHaveBeenCalledWith(surveyState);
    expect(result.ok).toBe(true);
  });

  test("sendResponse uses accumulated response state when bootstrap create is enabled", async () => {
    surveyState.shouldCreateResponseFromState = true;
    surveyState.responseAcc = {
      finished: true,
      data: { q1: "saved", q2: "latest" },
      ttc: { q1: 100, q2: 200 },
      variables: { locale: "en" },
      language: "en",
      meta: { url: "https://example.com" },
      endingId: "ending-1",
    };
    apiMock.createResponse.mockResolvedValue(createdResponse);

    await queue.sendResponse({
      data: { q2: "latest" },
      hiddenFields: { hidden: "value" },
      finished: false,
      language: "de",
      endingId: null,
    });

    expect(apiMock.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        finished: true,
        data: { q1: "saved", q2: "latest", hidden: "value" },
        ttc: { q1: 100, q2: 200 },
        variables: { locale: "en" },
        language: "en",
        meta: { url: "https://example.com" },
        endingId: "ending-1",
        displayId: "display1",
      })
    );
  });

  test("sendResponse carries the Mark as low quality flag on an update and on a create (ENG-6933)", async () => {
    apiMock.createResponse.mockResolvedValue(createdResponse);
    await queue.sendResponse({ ...responseUpdate, markLowQuality: true });
    expect(apiMock.createResponse).toHaveBeenCalledWith(expect.objectContaining({ markLowQuality: true }));

    surveyState.responseId = "resp1";
    apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    await queue.sendResponse({ ...responseUpdate, markLowQuality: true });
    expect(apiMock.updateResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseId: "resp1", markLowQuality: true })
    );
  });

  test("an invite link's token rides on the create and on every update (ADR 0094)", async () => {
    surveyState.inviteToken = "aB3dE5gH7jK9mN1pQ3sT5v";
    apiMock.createResponse.mockResolvedValue(createdResponse);
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({ inviteToken: "aB3dE5gH7jK9mN1pQ3sT5v" })
    );

    surveyState.responseId = "resp1";
    apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    await queue.sendResponse(responseUpdate);
    expect(apiMock.updateResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseId: "resp1", inviteToken: "aB3dE5gH7jK9mN1pQ3sT5v" })
    );
  });

  test("the distribution rides on the create and on every update (ADR 0113)", async () => {
    surveyState.distributionId = "link0000000000000000001";
    apiMock.createResponse.mockResolvedValue(createdResponse);
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({ distributionId: "link0000000000000000001" })
    );

    surveyState.responseId = "resp1";
    apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    await queue.sendResponse(responseUpdate);
    expect(apiMock.updateResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseId: "resp1", distributionId: "link0000000000000000001" })
    );
  });

  test("the create asks for a continue key only when the page can keep one, and no update does (ADR 0124)", async () => {
    apiMock.createResponse.mockResolvedValue(createdResponse);
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestContinueKey: undefined })
    );

    surveyState.requestContinueKey = true;
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestContinueKey: true })
    );

    surveyState.responseId = "resp1";
    apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
    await queue.sendResponse(responseUpdate);
    expect(apiMock.updateResponse.mock.lastCall?.[0]).not.toHaveProperty("requestContinueKey");
  });

  test("waiting for the last save gives up when the server never answers", async () => {
    vi.useFakeTimers();
    try {
      const hanging = new ResponseQueue(getConfig({ surveyId: "s-hangs" }), surveyState);
      vi.mocked(hanging.api.createResponse).mockReturnValue(new Promise(() => {}));
      hanging.add(responseUpdate);
      const settled = vi.fn<(result: unknown) => void>();
      void hanging.waitUntilSent().then(() => settled("sent"), settled);

      // The four tries of a failing save, with their pauses, still fit.
      await vi.advanceTimersByTimeAsync(20_000);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(settled).toHaveBeenCalledWith(expect.any(Error));
    } finally {
      vi.useRealTimers();
    }
  });

  describe("telling the host about a save (ADR 0124)", () => {
    const onResponseSaved = vi.fn<NonNullable<QueueConfig["onResponseSaved"]>>();
    const partial = { ...responseUpdate, finished: false };

    beforeEach(() => {
      onResponseSaved.mockReset();
      queue.config.onResponseSaved = onResponseSaved;
    });

    test("hands over the key of the create, and reports every later save without one", async () => {
      apiMock.createResponse.mockResolvedValue({
        ok: true,
        data: { id: "newid", continueKey: "newid.k", quotaFull: false },
      });
      await queue.sendResponse(partial);
      expect(onResponseSaved).toHaveBeenLastCalledWith({
        responseId: "newid",
        continueKey: "newid.k",
        finished: false,
      });

      surveyState.responseId = "newid";
      apiMock.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
      await queue.sendResponse(partial);
      expect(onResponseSaved).toHaveBeenLastCalledWith({ responseId: "newid", finished: false });

      await queue.sendResponse(responseUpdate);
      expect(onResponseSaved).toHaveBeenLastCalledWith({ responseId: "newid", finished: true });
      expect(onResponseSaved).toHaveBeenCalledTimes(3);
    });

    test("reports the end when the create carried it from an earlier page", async () => {
      apiMock.createResponse.mockResolvedValue(createdResponse);
      surveyState.shouldCreateResponseFromState = true;
      surveyState.responseAcc = responseUpdate;

      await queue.sendResponse(partial);

      expect(onResponseSaved).toHaveBeenCalledWith(expect.objectContaining({ finished: true }));
    });

    test("reports the end when a quota ends the survey", async () => {
      const quota = { id: "q1", action: "endSurvey", endingCardId: "e1" } as const;
      apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid", quotaFull: true, quota } });

      await queue.sendResponse(partial);

      expect(onResponseSaved).toHaveBeenCalledWith({ responseId: "newid", finished: true });
    });

    test("says nothing about a save that failed", async () => {
      apiMock.createResponse.mockResolvedValue({
        ok: false,
        error: { code: "network_error", status: 500, message: "offline" },
      });

      await queue.sendResponse(partial);

      expect(onResponseSaved).not.toHaveBeenCalled();
    });

    test("a host that throws does not turn the save into a failure", async () => {
      onResponseSaved.mockImplementation(() => {
        throw new Error("host");
      });
      apiMock.createResponse.mockResolvedValue(createdResponse);

      expect((await queue.sendResponse(partial)).ok).toBe(true);
    });
  });

  test("without an invite, no token is sent", async () => {
    apiMock.createResponse.mockResolvedValue(createdResponse);
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenCalledWith(expect.objectContaining({ inviteToken: undefined }));
  });

  test("a create from the accumulated response carries the flag an earlier submit asked for (ENG-6933)", async () => {
    surveyState.shouldCreateResponseFromState = true;
    surveyState.responseAcc = { finished: false, data: { q1: "a" }, ttc: {}, markLowQuality: true };
    apiMock.createResponse.mockResolvedValue(createdResponse);

    await queue.sendResponse({ data: { q2: "b" }, finished: false });

    expect(apiMock.createResponse).toHaveBeenCalledWith(expect.objectContaining({ markLowQuality: true }));
  });

  test("sendResponse notifies when a responseId is created", async () => {
    const onResponseCreated = vi.fn<NonNullable<QueueConfig["onResponseCreated"]>>();
    queue = new ResponseQueue(getConfig({ onResponseCreated }), surveyState);
    apiMock = vi.mocked(queue.api);
    apiMock.createResponse.mockResolvedValue(createdResponse);

    await queue.sendResponse(responseUpdate);

    expect(onResponseCreated).toHaveBeenCalledWith("newid", { ownerUnproven: false, displayId: "display1" });
  });

  test("sendResponse returns err if createResponse fails", async () => {
    apiMock.createResponse.mockResolvedValue({
      ok: false,
      error: { code: "internal_server_error", message: "Request failed", status: 500 },
    });
    const result = await queue.sendResponse(responseUpdate);
    expect(result).toMatchObject({ ok: false, error: { code: "internal_server_error" } });
  });

  test("sendResponse handles unexpected errors", async () => {
    apiMock.createResponse.mockRejectedValue(new Error("Unexpected error"));
    const result = await queue.sendResponse(responseUpdate);
    expect(result).toMatchObject({ ok: false, error: { code: "internal_server_error" } });
  });

  test("updateSurveyState updates surveyState", () => {
    const newState = getSurveyState();
    queue.updateSurveyState(newState);
    expect(queue["surveyState"]).toBe(newState);
  });

  test("processQueueAsync returns success false if queue empty", async () => {
    const result = await queue.processQueue();
    expect(result.success).toBe(false);
  });

  test("processQueueAsync returns success false if request in progress", async () => {
    queue["isRequestInProgress"] = true;
    const result = await queue.processQueue();
    expect(result.success).toBe(false);
  });

  test("processQueueAsync returns success true on successful send", async () => {
    queue.queue.push(responseUpdate);
    vi.spyOn(queue, "sendResponse").mockResolvedValue(ok(true));
    const result = await queue.processQueue();
    expect(result.success).toBe(true);
    expect(queue.queue).toHaveLength(0);
  });
});
