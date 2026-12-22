// @vitest-environment happy-dom
import { flushPromises, getConfig, getSurveyState, responseUpdate } from "./__mocks__/response.queue-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { ResponseQueue, _syncLocks } from "./response-queue";
import { SurveyState } from "./survey-state";

describe("ResponseQueue", () => {
  let surveyState: SurveyState;
  let config: ReturnType<typeof getConfig>;
  let queue: ResponseQueue;

  beforeEach(() => {
    surveyState = getSurveyState();
    config = getConfig();
    queue = new ResponseQueue(config, surveyState);
    vi.clearAllMocks();
    _syncLocks.clear();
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
});
