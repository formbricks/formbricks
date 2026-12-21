// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { RESPONSE_ALREADY_FINISHED_ERROR_CODE } from "@formbricks/types/errors";
import { TResponseUpdate } from "@formbricks/types/responses";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { serializeSurveyState } from "./response-payload";
import { ResponseQueue, _syncLocks, delay } from "./response-queue";
import { SurveyState } from "./survey-state";

// Suppress noisy console output from retry logic during tests
beforeAll(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterAll(() => {
  vi.restoreAllMocks();
});

vi.mock("./offline-storage", () => ({
  addPendingResponse: vi.fn().mockResolvedValue(1),
  countPendingResponsesStrict: vi.fn().mockResolvedValue(0),
  getPendingResponsesStrict: vi.fn().mockResolvedValue([]),
  removePendingResponseStrict: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./api-client", () => ({
  ApiClient: vi.fn(function ApiClient() {
    return {
      updateResponse: vi.fn(),
      createResponse: vi.fn(),
    };
  }),
}));

const getSurveyState: () => SurveyState = () => ({
  responseId: null,
  displayId: "display1",
  userId: "user1",
  contactId: "contact1",
  surveyId: "survey1",
  singleUseId: "single1",
  pinAuthToken: null,
  inviteToken: null,
  distributionId: null,
  restoredFromProgress: false,
  shouldCreateResponseFromState: false,
  responseAcc: { finished: false, data: {}, ttc: {}, variables: {} },
  updateResponseId: vi.fn(),
  updateDisplayId: vi.fn(),
  updateUserId: vi.fn(),
  updateContactId: vi.fn(),
  enableBootstrapResponseCreate: vi.fn(),
  disableBootstrapResponseCreate: vi.fn(),
  accumulateResponse: vi.fn(),
  isResponseFinished: vi.fn(),
  clear: vi.fn(),
  copy: vi.fn(),
  setSurveyId: vi.fn(),
});

const getConfig = (overrides = {}) => ({
  appUrl: "http://localhost",
  workspaceId: "ws1",
  retryAttempts: 2,
  setSurveyState: vi.fn(),
  onResponseSendingFailed: vi.fn(),
  onResponseSendingFinished: vi.fn(),
  ...overrides,
});

const responseUpdate: TResponseUpdate = {
  data: { foo: "bar" },
  hiddenFields: {},
  finished: true,
};

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
      () => new Promise((resolve) => (finishCreate = () => resolve(ok({ id: "r1" }) as never)))
    );
    vi.mocked(second.api.updateResponse).mockResolvedValue(ok({}) as never);
    vi.mocked(first.api.updateResponse).mockResolvedValue(ok({}) as never);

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
    vi.mocked(queue.api.updateResponse).mockResolvedValue(ok({}) as never);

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
  let surveyState: SurveyState;
  let config: ReturnType<typeof getConfig>;
  let queue: ResponseQueue;
  let apiMock: any;

  beforeEach(() => {
    surveyState = getSurveyState();
    config = getConfig();
    queue = new ResponseQueue(config, surveyState);
    apiMock = queue.api;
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
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });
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
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });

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
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });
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
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });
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

  test("the distribution rides on the create and on every update (ADR 0109)", async () => {
    surveyState.distributionId = "link0000000000000000001";
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });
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

  test("without an invite, no token is sent", async () => {
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });
    await queue.sendResponse(responseUpdate);
    expect(apiMock.createResponse).toHaveBeenCalledWith(expect.objectContaining({ inviteToken: undefined }));
  });

  test("a create from the accumulated response carries the flag an earlier submit asked for (ENG-6933)", async () => {
    surveyState.shouldCreateResponseFromState = true;
    surveyState.responseAcc = { finished: false, data: { q1: "a" }, ttc: {}, markLowQuality: true };
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });

    await queue.sendResponse({ data: { q2: "b" }, finished: false });

    expect(apiMock.createResponse).toHaveBeenCalledWith(expect.objectContaining({ markLowQuality: true }));
  });

  test("sendResponse notifies when a responseId is created", async () => {
    const onResponseCreated = vi.fn();
    queue = new ResponseQueue(getConfig({ onResponseCreated }), surveyState);
    apiMock = queue.api;
    apiMock.createResponse.mockResolvedValue({ ok: true, data: { id: "newid" } });

    await queue.sendResponse(responseUpdate);

    expect(onResponseCreated).toHaveBeenCalledWith("newid");
  });

  test("sendResponse returns err if createResponse fails", async () => {
    apiMock.createResponse.mockResolvedValue({ ok: false, error: { code: "internal_server_error" } });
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

  test("processQueueAsync returns success false after max attempts", async () => {
    queue.queue.push(responseUpdate);
    vi.spyOn(queue, "sendResponse").mockResolvedValue(
      err({
        code: "internal_server_error",
        message: "An error occurred while sending the response.",
        status: 500,
      })
    );
    const result = await queue.processQueue();
    expect(result.success).toBe(false);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingError
    );
  });

  test("processQueueAsync returns success false on recaptcha error", async () => {
    queue.queue.push(responseUpdate);
    vi.spyOn(queue, "sendResponse").mockResolvedValue(
      err({
        code: "internal_server_error",
        message: "An error occurred while sending the response.",
        status: 500,
        details: {
          code: "recaptcha_verification_failed",
        },
      })
    );
    const result = await queue.processQueue();
    expect(result.success).toBe(false);
    expect(config.onResponseSendingFailed).toHaveBeenCalledWith(
      responseUpdate,
      TResponseErrorCodesEnum.RecaptchaError
    );
  });

  test("getUnsentData returns empty object when queue is empty", () => {
    const unsentData = queue.getUnsentData();
    expect(unsentData).toEqual({});
  });

  test("getUnsentData returns data from single item in queue", () => {
    queue.queue.push({ data: { q1: "answer1" }, hiddenFields: {}, finished: false });
    const unsentData = queue.getUnsentData();
    expect(unsentData).toEqual({ q1: "answer1" });
  });

  test("getUnsentData aggregates data from multiple items in queue", () => {
    queue.queue.push({ data: { q1: "answer1" }, hiddenFields: {}, finished: false });
    queue.queue.push({ data: { q2: "answer2" }, hiddenFields: {}, finished: false });
    queue.queue.push({ data: { q3: "answer3" }, hiddenFields: {}, finished: true });
    const unsentData = queue.getUnsentData();
    expect(unsentData).toEqual({ q1: "answer1", q2: "answer2", q3: "answer3" });
  });

  test("getUnsentData overwrites duplicate keys with latest value", () => {
    queue.queue.push({ data: { q1: "answer1" }, hiddenFields: {}, finished: false });
    queue.queue.push({ data: { q1: "updated_answer1", q2: "answer2" }, hiddenFields: {}, finished: false });
    const unsentData = queue.getUnsentData();
    expect(unsentData).toEqual({ q1: "updated_answer1", q2: "answer2" });
  });

  // --- Offline persistence tests ---

  test("add processes the in-memory queue when IndexedDB persistence rejects", async () => {
    const { addPendingResponse } = await import("./offline-storage");
    const error = new Error("quota exceeded");
    vi.mocked(addPendingResponse).mockRejectedValueOnce(error);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const processSpy = vi.spyOn(offlineQueue, "processQueue").mockResolvedValue({ success: true });

    offlineQueue.add(responseUpdate);
    await flushPromises();

    expect(processSpy).toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to persist pending response to IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("an empty replay sends an answer whose IndexedDB write failed during the read", async () => {
    const { addPendingResponse, getPendingResponsesStrict } = await import("./offline-storage");
    const state = new SurveyState("s1");
    state.updateResponseId("r1");
    const offlineQueue = new ResponseQueue(getConfig({ persistOffline: true, surveyId: "s1" }), state);
    vi.mocked(offlineQueue.api.updateResponse).mockResolvedValue(ok({ quotaFull: false }));
    vi.mocked(addPendingResponse).mockRejectedValueOnce(new Error("quota exceeded"));
    vi.mocked(getPendingResponsesStrict).mockImplementationOnce(async () => {
      offlineQueue.add(responseUpdate);
      await flushPromises();
      return [];
    });

    expect(await offlineQueue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 0 });
    await flushPromises();
    expect(offlineQueue.api.updateResponse).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ responseId: "r1", data: responseUpdate.data })
    );
    expect(offlineQueue.queue).toHaveLength(0);
  });

  test("add processes the in-memory queue when IndexedDB persistence is unavailable", async () => {
    const { addPendingResponse } = await import("./offline-storage");
    vi.mocked(addPendingResponse).mockResolvedValueOnce(-1);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const processSpy = vi.spyOn(offlineQueue, "processQueue").mockResolvedValue({ success: true });

    offlineQueue.add(responseUpdate);
    await flushPromises();

    expect(processSpy).toHaveBeenCalled();
    expect(offlineQueue["pendingDbIds"].has(responseUpdate)).toBe(false);
  });

  test("processQueue returns false when offline and persistOffline is enabled", async () => {
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    const result = await offlineQueue.processQueue();
    expect(result.success).toBe(false);
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });

  test("processQueue returns false when isSyncing is true", async () => {
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    _syncLocks.set("s1", true);
    const result = await offlineQueue.processQueue();
    expect(result.success).toBe(false);
  });

  test("processQueue bails out when counting IndexedDB entries rejects", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    const error = new Error("count failed");
    vi.mocked(countPendingResponsesStrict).mockRejectedValueOnce(error);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    const sendSpy = vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));

    const result = await offlineQueue.processQueue();

    expect(result.success).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to count pending responses in IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("processQueue defers to sync when multiple IDB entries exist", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    vi.mocked(countPendingResponsesStrict).mockResolvedValue(3);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push({ data: { q1: "answer" }, finished: false });

    const syncSpy = vi.spyOn(offlineQueue, "syncPersistedResponses").mockResolvedValue({
      success: true,
      syncedCount: 3,
    });

    const result = await offlineQueue.processQueue();
    expect(result.success).toBe(false);
    expect(syncSpy).toHaveBeenCalled();
    expect(_syncLocks.getRequestInProgress("s1")).toBe(false);
  });

  test("processQueue logs rejected background sync attempts", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    const error = new Error("sync failed");
    vi.mocked(countPendingResponsesStrict).mockResolvedValueOnce(3);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push({ data: { q1: "answer" }, finished: false });
    vi.spyOn(offlineQueue, "syncPersistedResponses").mockRejectedValueOnce(error);

    const result = await offlineQueue.processQueue();
    await flushPromises();

    expect(result.success).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to sync persisted responses in background",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("processQueue bails out if syncPersistedResponses starts during countPendingResponsesStrict await", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    // Simulate syncPersistedResponses starting during the async gap
    vi.mocked(countPendingResponsesStrict).mockImplementation(async () => {
      // While countPendingResponsesStrict is resolving, isSyncing becomes true
      _syncLocks.set("s1", true);
      return 1;
    });

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push({ data: { q1: "answer" }, finished: false });

    const sendSpy = vi.spyOn(offlineQueue as any, "sendResponseWithRetry");

    const result = await offlineQueue.processQueue();
    expect(result.success).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  test("processQueue sends directly when it is the only IDB entry", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    vi.mocked(countPendingResponsesStrict).mockResolvedValue(1);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push({ data: { q1: "answer" }, finished: false });

    vi.spyOn(offlineQueue as any, "sendResponseWithRetry").mockImplementation(async () => {
      offlineQueue.queue.shift();
      return { success: true };
    });

    const result = await offlineQueue.processQueue();
    expect(result.success).toBe(true);
  });

  test("processQueue keeps pendingDbIds until IndexedDB removal resolves", async () => {
    const { countPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    vi.mocked(countPendingResponsesStrict).mockResolvedValueOnce(1);

    let resolveRemove!: () => void;
    vi.mocked(removePendingResponseStrict).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRemove = resolve;
        })
    );

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    offlineQueue["pendingDbIds"].set(responseUpdate, 10);
    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));

    const resultPromise = offlineQueue.processQueue();
    await flushPromises();

    expect(removePendingResponseStrict).toHaveBeenCalledWith(10);
    expect(offlineQueue["pendingDbIds"].has(responseUpdate)).toBe(true);

    resolveRemove();
    const result = await resultPromise;

    expect(result.success).toBe(true);
    expect(offlineQueue["pendingDbIds"].has(responseUpdate)).toBe(false);
  });

  test("processQueue keeps pendingDbIds and clears request lock when IndexedDB removal rejects", async () => {
    const { countPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    const error = new Error("delete failed");
    vi.mocked(countPendingResponsesStrict).mockResolvedValueOnce(1);
    vi.mocked(removePendingResponseStrict).mockRejectedValueOnce(error);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    offlineQueue["pendingDbIds"].set(responseUpdate, 10);
    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));

    const result = await offlineQueue.processQueue();

    expect(result.success).toBe(true);
    expect(offlineQueue["pendingDbIds"].has(responseUpdate)).toBe(true);
    expect(_syncLocks.getRequestInProgress("s1")).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to remove sent response from IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("processQueue ignores already-sent rows while IndexedDB cleanup is pending", async () => {
    const { countPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    const firstUpdate = { ...responseUpdate, data: { step: "first" } };
    const secondUpdate = { ...responseUpdate, data: { step: "second" } };
    const error = new Error("delete failed");

    vi.mocked(countPendingResponsesStrict).mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    vi.mocked(removePendingResponseStrict)
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const sendSpy = vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));
    const syncSpy = vi.spyOn(offlineQueue, "syncPersistedResponses");

    offlineQueue.queue.push(firstUpdate);
    offlineQueue["pendingDbIds"].set(firstUpdate, 10);
    await offlineQueue.processQueue();

    offlineQueue.queue.push(secondUpdate);
    offlineQueue["pendingDbIds"].set(secondUpdate, 11);
    const result = await offlineQueue.processQueue();

    expect(result.success).toBe(true);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(sendSpy).toHaveBeenNthCalledWith(1, firstUpdate);
    expect(sendSpy).toHaveBeenNthCalledWith(2, secondUpdate);
    expect(removePendingResponseStrict).toHaveBeenNthCalledWith(2, 10);
    expect(removePendingResponseStrict).toHaveBeenNthCalledWith(3, 11);
  });

  test("loadPersistedQueue returns 0 when persistOffline is disabled", async () => {
    const count = await queue.loadPersistedQueue();
    expect(count).toBe(0);
  });

  test("loadPersistedQueue delegates to countPendingResponsesStrict", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    vi.mocked(countPendingResponsesStrict).mockResolvedValue(3);
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const count = await offlineQueue.loadPersistedQueue();
    expect(count).toBe(3);
    expect(countPendingResponsesStrict).toHaveBeenCalledWith("s1");
  });

  test("getPendingCount returns 0 when counting IndexedDB entries rejects", async () => {
    const { countPendingResponsesStrict } = await import("./offline-storage");
    const error = new Error("count failed");
    vi.mocked(countPendingResponsesStrict).mockRejectedValueOnce(error);
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );

    const count = await offlineQueue.getPendingCount();

    expect(count).toBe(0);
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to count pending responses in IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("getPendingCount returns 0 when persistOffline is disabled", async () => {
    const count = await queue.getPendingCount();
    expect(count).toBe(0);
  });

  test("syncPersistedResponses returns early when persistOffline is disabled", async () => {
    const result = await queue.syncPersistedResponses();
    expect(result).toEqual({ success: true, syncedCount: 0 });
  });

  test("syncPersistedResponses returns early when already syncing", async () => {
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    _syncLocks.set("s1", true);
    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: false, syncedCount: 0 });
  });

  test("syncPersistedResponses returns early when a processQueue request is in flight", async () => {
    _syncLocks.setRequestInProgress("s1", true);
    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: false, syncedCount: 0 });
  });

  test("syncPersistedResponses on a new instance sees isRequestInProgress from an old instance", async () => {
    // Simulate instance A having a request in flight (module-level lock)
    _syncLocks.setRequestInProgress("s1", true);
    // Instance B is newly created (e.g. React useMemo recomputation)
    const instanceB = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    const result = await instanceB.syncPersistedResponses();
    expect(result).toEqual({ success: false, syncedCount: 0 });
  });

  test("syncPersistedResponses returns failure when reading IndexedDB rejects", async () => {
    const { getPendingResponsesStrict } = await import("./offline-storage");
    const error = new Error("read failed");
    vi.mocked(getPendingResponsesStrict).mockRejectedValueOnce(error);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );

    const result = await offlineQueue.syncPersistedResponses();

    expect(result).toEqual({ success: false, syncedCount: 0 });
    expect(_syncLocks.get("s1")).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to sync persisted responses from IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("offline pages share the replayed response id without claiming the current display", async () => {
    const { getPendingResponsesStrict } = await import("./offline-storage");
    const previous = new SurveyState("s1");
    previous.updateDisplayId("previous-display");
    vi.mocked(getPendingResponsesStrict).mockResolvedValueOnce(
      [1, 2].map((page) => ({
        id: page,
        surveyId: "s1",
        responseUpdate: { data: { page }, finished: page === 2 },
        surveyStateSnapshot: serializeSurveyState(previous),
        createdAt: page,
      }))
    );

    const current = new SurveyState("s1");
    current.updateDisplayId("current-display");
    const offlineQueue = new ResponseQueue(getConfig({ persistOffline: true, surveyId: "s1" }), current);
    vi.mocked(offlineQueue.api.createResponse).mockResolvedValue(ok({ id: "replayed", quotaFull: false }));
    vi.mocked(offlineQueue.api.updateResponse).mockResolvedValue(ok({ quotaFull: false }));

    expect(await offlineQueue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 2 });
    expect(offlineQueue.api.createResponse).toHaveBeenCalledWith(
      expect.objectContaining({ displayId: "previous-display", data: { page: 1 } })
    );
    expect(offlineQueue.api.updateResponse).toHaveBeenCalledWith(
      expect.objectContaining({ responseId: "replayed", data: { page: 2 } })
    );
    expect(current.responseId).toBeNull();
  });

  test("syncPersistedResponses sends entries and clears queue on success", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    vi.mocked(getPendingResponsesStrict).mockResolvedValue([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    const offlineState = getSurveyState();
    const offlineQueue = new ResponseQueue(getConfig({ persistOffline: true, surveyId: "s1" }), offlineState);
    offlineQueue.queue.push(responseUpdate);
    offlineQueue["pendingDbIds"].set(responseUpdate, 10);

    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));

    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: true, syncedCount: 1 });
    expect(removePendingResponseStrict).toHaveBeenCalledWith(10);
    expect(offlineQueue.queue).toHaveLength(0);
    expect(_syncLocks.get("s1")).toBe(false);
  });

  test("syncPersistedResponses removes synced queue items by IndexedDB id", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    const inFlightUpdate = { ...responseUpdate, data: { step: "in-flight" } };
    const syncedUpdate = { ...responseUpdate, data: { step: "synced" } };

    vi.mocked(getPendingResponsesStrict).mockResolvedValueOnce([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate: syncedUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(inFlightUpdate, syncedUpdate);
    offlineQueue["pendingDbIds"].set(syncedUpdate, 10);

    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));
    vi.spyOn(offlineQueue, "processQueue").mockResolvedValue({ success: false });

    const result = await offlineQueue.syncPersistedResponses();

    expect(result).toEqual({ success: true, syncedCount: 1 });
    expect(removePendingResponseStrict).toHaveBeenCalledWith(10);
    expect(offlineQueue.queue).toEqual([inFlightUpdate]);
    expect(offlineQueue["pendingDbIds"].has(syncedUpdate)).toBe(false);
  });

  test("syncPersistedResponses returns failure when removing a synced IndexedDB entry rejects", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    const error = new Error("delete failed");
    vi.mocked(getPendingResponsesStrict).mockResolvedValueOnce([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);
    vi.mocked(removePendingResponseStrict).mockRejectedValueOnce(error);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    offlineQueue["pendingDbIds"].set(responseUpdate, 10);
    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(ok(true));

    const result = await offlineQueue.syncPersistedResponses();

    expect(result).toEqual({ success: false, syncedCount: 0 });
    expect(offlineQueue.queue).toHaveLength(0);
    expect(_syncLocks.get("s1")).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      "Formbricks: Failed to remove synced response from IndexedDB",
      expect.objectContaining({ error, surveyId: "s1" })
    );
  });

  test("syncPersistedResponses stops on server error", async () => {
    const { getPendingResponsesStrict } = await import("./offline-storage");
    vi.mocked(getPendingResponsesStrict).mockResolvedValue([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(
      err({ code: "internal_server_error", message: "fail", status: 500 })
    );

    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: false, syncedCount: 0 });
    expect(_syncLocks.get("s1")).toBe(false);
  });

  test("syncPersistedResponses retries 404 as createResponse by resetting responseId", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    vi.mocked(getPendingResponsesStrict).mockResolvedValue([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: "r1",
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    // Use a state that actually mutates on updateResponseId/updateDisplayId
    const offlineState = getSurveyState();
    offlineState.updateResponseId = vi.fn((id: string) => {
      offlineState.responseId = id;
    });
    offlineState.updateDisplayId = vi.fn((id: string) => {
      offlineState.displayId = id;
    });

    const offlineQueue = new ResponseQueue(getConfig({ persistOffline: true, surveyId: "s1" }), offlineState);

    // First call: 404 (updateResponse fails), second call: retry as createResponse succeeds
    vi.spyOn(offlineQueue, "sendResponse")
      .mockResolvedValueOnce(err({ code: "not_found", message: "not found", status: 404 }))
      .mockResolvedValueOnce(ok(true));

    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: true, syncedCount: 1 });
    expect(offlineQueue.sendResponse).toHaveBeenCalledTimes(2);
    expect(removePendingResponseStrict).toHaveBeenCalledWith(10);
    // responseId should have been reset to null for the retry
    expect(offlineState.responseId).toBeNull();
  });

  test("syncPersistedResponses removes terminal 409 entries and continues", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    vi.mocked(getPendingResponsesStrict).mockResolvedValue([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
      {
        id: 11,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    vi.spyOn(offlineQueue, "sendResponse")
      .mockResolvedValueOnce(err({ code: "bad_request", message: "already completed", status: 409 }))
      .mockResolvedValueOnce(ok(true));

    const result = await offlineQueue.syncPersistedResponses();
    expect(result).toEqual({ success: true, syncedCount: 1 });
    expect(removePendingResponseStrict).toHaveBeenCalledWith(10);
    expect(removePendingResponseStrict).toHaveBeenCalledWith(11);
  });

  test("syncPersistedResponses keeps recoverable 4xx entries", async () => {
    const { getPendingResponsesStrict, removePendingResponseStrict } = await import("./offline-storage");
    vi.mocked(getPendingResponsesStrict).mockResolvedValueOnce([
      {
        id: 10,
        surveyId: "s1",
        responseUpdate,
        surveyStateSnapshot: {
          responseId: null,
          displayId: "d1",
          surveyId: "s1",
          singleUseId: null,
          userId: null,
          contactId: null,
          responseAcc: { finished: false, data: {} },
        },
        createdAt: Date.now(),
      },
    ]);

    const offlineQueue = new ResponseQueue(
      getConfig({ persistOffline: true, surveyId: "s1" }),
      getSurveyState()
    );
    offlineQueue.queue.push(responseUpdate);
    offlineQueue["pendingDbIds"].set(responseUpdate, 10);

    vi.spyOn(offlineQueue, "sendResponse").mockResolvedValue(
      err({ code: "unauthorized", message: "unauthorized", status: 401 })
    );

    const result = await offlineQueue.syncPersistedResponses();

    expect(result).toEqual({ success: false, syncedCount: 0 });
    expect(removePendingResponseStrict).not.toHaveBeenCalledWith(10);
    expect(offlineQueue.queue).toEqual([responseUpdate]);
    expect(offlineQueue["pendingDbIds"].get(responseUpdate)).toBe(10);
    expect(_syncLocks.get("s1")).toBe(false);
  });
  describe("queue recreated after every add while a send is in flight", () => {
    // The link-survey host re-renders on every page change, which rebuilds the ResponseQueue right
    // after each add(), so the newest instance can hold nothing at all. Every instance records into
    // one list, since which instance does the sending is an implementation detail.
    let sent: TResponseUpdate[];
    let holdNextSend: boolean;
    let failSends: boolean;
    let releaseHeldSend: () => void;

    const createQueue = (sharedState: SurveyState) => {
      const queueConfig = getConfig({ surveyId: "s1" });
      const instance = new ResponseQueue(queueConfig, sharedState);
      vi.spyOn(instance, "sendResponse").mockImplementation(async (update) => {
        sent.push(update);
        if (failSends) {
          return err({ code: "internal_server_error", message: "down", status: 500 });
        }
        if (holdNextSend) {
          holdNextSend = false;
          await new Promise<void>((resolve) => {
            releaseHeldSend = resolve;
          });
        }
        return ok(true);
      });
      return { instance, config: queueConfig };
    };

    beforeEach(() => {
      sent = [];
      holdNextSend = false;
      failSends = false;
      releaseHeldSend = () => {};
    });

    test("sends every update added during the in-flight send, in order", async () => {
      const sharedState = getSurveyState();
      sharedState.responseId = "response1";

      holdNextSend = true;
      const first = createQueue(sharedState);
      const firstUpdate: TResponseUpdate = { data: { q1: "first" }, finished: false };
      first.instance.add(firstUpdate);
      await flushPromises();
      expect(_syncLocks.getRequestInProgress("s1")).toBe(true);

      const editedUpdate: TResponseUpdate = { data: { q1: "edited" }, finished: false };
      createQueue(sharedState).instance.add(editedUpdate);
      const last = createQueue(sharedState);
      const finishUpdate: TResponseUpdate = { data: { q2: "done" }, finished: true };
      last.instance.add(finishUpdate);
      const newest = createQueue(sharedState); // rendered after Finish, nothing added to it
      await flushPromises();
      expect(sent).toEqual([firstUpdate]);

      releaseHeldSend();
      await flushPromises();
      await flushPromises();

      expect(sent).toEqual([firstUpdate, editedUpdate, finishUpdate]);
      expect(newest.instance.queue).toHaveLength(0);
      expect(_syncLocks.getRequestInProgress("s1")).toBe(false);
    });

    test("a manual Retry on the newest instance resends an update an older instance left queued", async () => {
      const sharedState = getSurveyState();
      sharedState.responseId = "response1";

      // The older instance's send fails through every retry, so its update stays queued; survey.tsx
      // then runs Retry on the newest instance.
      vi.useFakeTimers();
      try {
        failSends = true;
        const older = createQueue(sharedState);
        older.instance.add(responseUpdate);
        await vi.advanceTimersByTimeAsync(3000); // 1s + 2s backoff for retryAttempts: 2
        expect(older.config.onResponseSendingFailed).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
      const newest = createQueue(sharedState);

      failSends = false;
      const result = await newest.instance.processQueue();

      expect(result).toEqual({ success: true });
      expect(sent).toEqual([responseUpdate, responseUpdate, responseUpdate]);
      expect(newest.instance.queue).toHaveLength(0);
    });
  });
});
