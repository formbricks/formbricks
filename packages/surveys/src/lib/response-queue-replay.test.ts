import "fake-indexeddb/auto";
import { afterEach, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { ApiClient } from "./api-client";
import { addPendingResponse, getPendingResponsesStrict } from "./offline-storage";
import { serializeSurveyState } from "./response-payload";
import { ResponseQueue, _syncLocks } from "./response-queue";
import { SurveyState } from "./survey-state";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  _syncLocks.clear();
});

const setupReplay = async (surveyId: string) => {
  const previous = new SurveyState(surveyId);
  previous.updateDisplayId("old-display");
  for (const page of [1, 2]) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { page }, finished: page === 2 },
      surveyStateSnapshot: serializeSurveyState(previous),
      createdAt: page * 2,
    });
  }

  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onResponseCreated: vi.fn(),
  };
  const live = new SurveyState(surveyId);
  live.updateDisplayId("new-display");
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "old-response", quotaFull: false }));
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  return { config, live, create, update };
};

test("a rebuilt queue retries the second offline page against the first page's response", async () => {
  const surveyId = "partial-replay";
  const { config, live, create, update } = await setupReplay(surveyId);
  update.mockResolvedValueOnce(err({ code: "internal_server_error", message: "Unavailable", status: 503 }));

  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: false,
    syncedCount: 1,
  });
  expect(await getPendingResponsesStrict(surveyId)).toMatchObject([
    { responseUpdate: { data: { page: 2 } }, surveyStateSnapshot: { responseId: "old-response" } },
  ]);
  _syncLocks.clear();

  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 1,
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ responseId: "old-response", data: { page: 2 } })
  );
  expect(await getPendingResponsesStrict(surveyId)).toEqual([]);
  expect(live.responseId).toBeNull();
  expect(config.onResponseCreated).not.toHaveBeenCalled();
});

test("after a reload without progress, interleaved live and older pages retry their own responses", async () => {
  const surveyId = "live-replay";
  const { config, live, create, update } = await setupReplay(surveyId);
  for (const page of [1, 2]) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { livePage: page }, finished: page === 2 },
      surveyStateSnapshot: serializeSurveyState(live),
      createdAt: page * 2 - 1,
    });
  }
  create.mockResolvedValueOnce(ok({ id: "live-response", quotaFull: false }));
  update.mockResolvedValueOnce(err({ code: "internal_server_error", message: "Unavailable", status: 503 }));

  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: false,
    syncedCount: 2,
  });
  expect(live.responseId).toBe("live-response");
  expect(await getPendingResponsesStrict(surveyId)).toMatchObject([
    { responseUpdate: { data: { livePage: 2 } }, surveyStateSnapshot: { responseId: "live-response" } },
    { responseUpdate: { data: { page: 2 } }, surveyStateSnapshot: { responseId: "old-response" } },
  ]);

  _syncLocks.clear();
  const fresh = new SurveyState(surveyId);
  expect(await new ResponseQueue(config, fresh).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 2,
  });
  expect(create).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ responseId: "live-response", data: { livePage: 2 } })
  );
  expect(update).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ responseId: "old-response", data: { page: 2 } })
  );
  expect(fresh.responseId).toBeNull();
  expect(config.onResponseCreated).toHaveBeenCalledTimes(1);
});

test("an aborted write keeps both pages and retries the response id transfer before sending page two", async () => {
  const surveyId = "aborted-replay";
  const { config, live, create, update } = await setupReplay(surveyId);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const put = IDBObjectStore.prototype.put;
  const abort = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = put.apply(this, args);
    this.transaction.abort();
    return request;
  });

  const queue = new ResponseQueue(config, live);
  expect(await queue.syncPersistedResponses()).toEqual({ success: false, syncedCount: 0 });
  expect(await queue.syncPersistedResponses()).toEqual({ success: false, syncedCount: 0 });
  expect(await getPendingResponsesStrict(surveyId)).toHaveLength(2);
  expect(update).not.toHaveBeenCalled();
  abort.mockRestore();

  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 1,
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ responseId: "old-response", data: { page: 2 } })
  );
  expect(await getPendingResponsesStrict(surveyId)).toEqual([]);
  expect(live.responseId).toBeNull();
});

test("a bootstrap create that already carries finished: true acknowledges the finished response", async () => {
  const surveyId = "bootstrap-finished-replay";
  const live = new SurveyState(surveyId);
  live.updateDisplayId("live-display");
  live.enableBootstrapResponseCreate();
  for (const page of [1, 2]) {
    const responseUpdate = { data: { page }, finished: page === 2 };
    live.accumulateResponse(responseUpdate);
    await addPendingResponse({
      surveyId,
      responseUpdate,
      surveyStateSnapshot: serializeSurveyState(live),
      createdAt: page,
    });
  }
  const onFinishedResponseAcknowledged = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onFinishedResponseAcknowledged,
  };
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "finished-response", quotaFull: false }));
  vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(
    err({ code: "bad_request", message: "Response is already finished", status: 400 })
  );

  await new ResponseQueue(config, live).syncPersistedResponses();

  expect(create).toHaveBeenCalledWith(expect.objectContaining({ finished: true }));
  expect(onFinishedResponseAcknowledged).toHaveBeenCalledWith("finished-response");
});

test("a finished entry that only a restored form's flag ties to the live display never releases its ID", async () => {
  const surveyId = "ambiguous-restored-replay";
  // Queued by another offline run of this survey before it had a display or response id.
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { other: "run" }, finished: true },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId)),
    createdAt: 1,
  });
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const onFinishedResponseAcknowledged = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onFinishedResponseAcknowledged,
  };
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "other-run-response", quotaFull: false }));

  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 1,
  });

  expect(create).toHaveBeenCalledWith(expect.objectContaining({ finished: true }));
  expect(onFinishedResponseAcknowledged).not.toHaveBeenCalled();
});

test("an ID created by an unattributable page stays unproven when its finishing page is retried", async () => {
  const surveyId = "ambiguous-restored-retry";
  const otherRun = new SurveyState(surveyId);
  for (const page of [1, 2]) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { page }, finished: page === 2 },
      surveyStateSnapshot: serializeSurveyState(otherRun),
      createdAt: page,
    });
  }
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const onFinishedResponseAcknowledged = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onFinishedResponseAcknowledged,
  };
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(
    ok({ id: "other-run-response", quotaFull: false })
  );
  const update = vi
    .spyOn(ApiClient.prototype, "updateResponse")
    .mockResolvedValueOnce(err({ code: "internal_server_error", message: "Unavailable", status: 503 }))
    .mockResolvedValue(ok({ quotaFull: false }));

  const queue = new ResponseQueue(config, live);
  expect(await queue.syncPersistedResponses()).toEqual({ success: false, syncedCount: 1 });
  _syncLocks.clear();
  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 1 });

  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ responseId: "other-run-response", finished: true })
  );
  expect(onFinishedResponseAcknowledged).not.toHaveBeenCalled();
});

test("the live run's own finishing save never releases an ID an unattributable page created", async () => {
  const surveyId = "ambiguous-restored-live-finish";
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { other: "run" }, finished: false },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId)),
    createdAt: 1,
  });
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const onFinishedResponseAcknowledged = vi.fn();
  const onResponseSendingFinished = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onFinishedResponseAcknowledged,
    onResponseSendingFinished,
  };
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(
    ok({ id: "other-run-response", quotaFull: false })
  );
  vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));

  const queue = new ResponseQueue(config, live);
  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 1 });
  expect(live.responseId).toBe("other-run-response");
  expect(serializeSurveyState(live)).toMatchObject({ ownerUnproven: true });

  _syncLocks.clear();
  vi.stubGlobal("navigator", { onLine: true });
  queue.add({ data: { mine: "answer" }, finished: true });
  await vi.waitFor(() => expect(onResponseSendingFinished).toHaveBeenCalled());

  expect(onFinishedResponseAcknowledged).not.toHaveBeenCalled();
});

test("an unattributable page that already carries a response ID marks the live state unproven", async () => {
  const surveyId = "ambiguous-restored-carried-id";
  const otherRun = new SurveyState(surveyId);
  otherRun.updateResponseId("other-run-response");
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { other: "run" }, finished: false },
    surveyStateSnapshot: serializeSurveyState(otherRun),
    createdAt: 1,
  });
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const onFinishedResponseAcknowledged = vi.fn();
  const onResponseSendingFinished = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onFinishedResponseAcknowledged,
    onResponseSendingFinished,
  };
  vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));

  const queue = new ResponseQueue(config, live);
  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 1 });
  expect(live.responseId).toBe("other-run-response");
  expect(live.responseOwnerUnproven).toBe(true);

  _syncLocks.clear();
  vi.stubGlobal("navigator", { onLine: true });
  queue.add({ data: { mine: "answer" }, finished: true });
  await vi.waitFor(() => expect(onResponseSendingFinished).toHaveBeenCalled());

  expect(onFinishedResponseAcknowledged).not.toHaveBeenCalled();
});

test("a response created for an unattributable page is reported to onResponseCreated as unproven", async () => {
  const surveyId = "ambiguous-restored-created-callback";
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { other: "run" }, finished: false },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId)),
    createdAt: 1,
  });
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const onResponseCreated = vi.fn();
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
    onResponseCreated,
  };
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(
    ok({ id: "other-run-response", quotaFull: false })
  );

  await new ResponseQueue(config, live).syncPersistedResponses();

  expect(onResponseCreated).toHaveBeenCalledWith("other-run-response", {
    ownerUnproven: true,
    displayId: null,
  });
});
