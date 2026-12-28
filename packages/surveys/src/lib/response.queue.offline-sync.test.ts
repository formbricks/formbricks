// @vitest-environment happy-dom
import { flushPromises, getConfig, getSurveyState, responseUpdate } from "./__mocks__/response.queue-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { TResponseUpdate } from "@formbricks/types/responses";
import { serializeSurveyState } from "./response-payload";
import { ResponseQueue, _syncLocks } from "./response-queue";
import { SurveyState } from "./survey-state";

describe("ResponseQueue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _syncLocks.clear();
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
    offlineState.updateResponseId = vi.fn<SurveyState["updateResponseId"]>((id) => {
      offlineState.responseId = id;
    });
    offlineState.updateDisplayId = vi.fn<SurveyState["updateDisplayId"]>((id) => {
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
