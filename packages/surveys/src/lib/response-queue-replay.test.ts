import "fake-indexeddb/auto";
import { afterEach, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { ApiClient } from "./api-client";
import {
  addPendingResponse,
  getPendingResponsesStrict,
  getSurveyProgress,
  saveSurveyProgress,
} from "./offline-storage";
import { serializeSurveyState } from "./response-payload";
import { ResponseQueue, _syncLocks } from "./response-queue";
import type { QueueConfig } from "./response-queue-state";
import { SurveyState } from "./survey-state";

type OnFinishedResponseAcknowledged = NonNullable<QueueConfig["onFinishedResponseAcknowledged"]>;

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
    onResponseCreated: vi.fn<NonNullable<QueueConfig["onResponseCreated"]>>(),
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

test("replay sends an answer queued during the last offline update without another interaction", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const surveyId = "answer-during-replay";
  const { config, live, update } = await setupReplay(surveyId);
  live.updateResponseId("live-response");
  const queue = new ResponseQueue(config, live);
  const answer = { data: { color: "Red" }, finished: false };
  update.mockImplementationOnce(async () => {
    queue.add(answer);
    // Wait for the write to finish while replay still owns the queue.
    expect(await getPendingResponsesStrict(surveyId)).toContainEqual(
      expect.objectContaining({ responseUpdate: answer })
    );
    return ok({ quotaFull: false });
  });

  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 2 });
  await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toEqual([]));
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ ...answer, responseId: "live-response" })
  );
});

test("a replay that stores the live answer says nothing is left unsent, and not before", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  const surveyId = "unsent-replay";
  const { config, live } = await setupReplay(surveyId);
  const onUnsentChange = vi.fn<NonNullable<QueueConfig["onUnsentChange"]>>();
  const queue = new ResponseQueue({ ...config, onUnsentChange }, live);
  queue.add({ data: { color: "Red" }, finished: false });
  await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toHaveLength(3));
  expect(onUnsentChange.mock.calls).toEqual([[true]]);

  vi.stubGlobal("navigator", { onLine: true });
  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 3 });
  expect(onUnsentChange.mock.calls).toEqual([[true], [false]]);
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

test.each(["old-response", "new-response"])(
  "replay of an already completed response clears only its own progress (saved %s)",
  async (responseId) => {
    const surveyId = `completed-replay-${responseId}`;
    const { config, live, update } = await setupReplay(surveyId);
    update.mockResolvedValueOnce(err({ code: "bad_request", message: "already completed", status: 409 }));
    const progress = {
      surveyId,
      blockId: "block-2",
      history: ["block-1"],
      responseData: { page: 1 },
      currentVariables: {},
      ttc: {},
      selectedLanguage: "default",
      surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId, { responseId })),
      updatedAt: Date.now(),
    };
    await saveSurveyProgress(progress);

    await new ResponseQueue(config, live).syncPersistedResponses();
    expect(await getPendingResponsesStrict(surveyId)).toEqual([]);
    expect(await getSurveyProgress(surveyId)).toEqual(responseId === "old-response" ? undefined : progress);
  }
);

test("interleaved offline pages of different single-use links stay in their own responses", async () => {
  const surveyId = "replay-by-link";
  // Offline from the start: no page got a display or response id.
  for (const [index, singleUseId] of ["first", "second", "third", "first"].entries()) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { link: singleUseId, page: index }, finished: false },
      surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId, { singleUseId })),
      createdAt: index,
    });
  }
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockImplementation((payload) =>
      Promise.resolve(ok({ id: `response-${payload.singleUseId ?? "none"}`, quotaFull: false }))
    );
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId, { singleUseId: "third" });
  live.restoredFromProgress = true;

  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
  };
  expect(await new ResponseQueue(config, live).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 4,
  });

  expect(create.mock.calls.map(([payload]) => [payload.singleUseId, payload.data])).toEqual([
    ["first", { link: "first", page: 0 }],
    ["second", { link: "second", page: 1 }],
    ["third", { link: "third", page: 2 }],
  ]);
  expect(update).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ responseId: "response-first", data: { link: "first", page: 3 } })
  );
  expect(live.responseId).toBe("response-third");
});

test("a single-use link reopened without its progress continues the response its queued page creates", async () => {
  const surveyId = "single-use-reopened";
  const previous = new SurveyState(surveyId, { singleUseId: "first" });
  previous.updateDisplayId("old-display");
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 1 }, finished: false },
    surveyStateSnapshot: serializeSurveyState(previous),
    createdAt: 1,
  });
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(
    ok({ id: "first-response", quotaFull: false })
  );
  const live = new SurveyState(surveyId, { singleUseId: "first" });
  live.updateDisplayId("new-display");
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, live).syncPersistedResponses();

  // A second create for the same single-use ID would be rejected, and the new answers dropped.
  expect(live.responseId).toBe("first-response");
});

test.each([
  { response: "the response on screen", singleUseId: "first", calls: 1 },
  { response: "another respondent's response", singleUseId: "second", calls: 0 },
])("syncing the last page of $response reports a finished survey $calls time(s)", async (testCase) => {
  const surveyId = `finished-${testCase.singleUseId}`;
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 1 }, finished: true },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId, { singleUseId: "first" })),
    createdAt: 1,
  });
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(ok({ id: "response", quotaFull: false }));
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
  const queue = new ResponseQueue(
    {
      appUrl: "http://localhost",
      workspaceId: "ws1",
      retryAttempts: 1,
      persistOffline: true,
      surveyId,
      onResponseSendingFinished,
    },
    new SurveyState(surveyId, { singleUseId: testCase.singleUseId })
  );

  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 1 });
  expect(onResponseSendingFinished).toHaveBeenCalledTimes(testCase.calls);
});

test("a single-use link reopened for another user sends queued pages as the user who answered them", async () => {
  const surveyId = "single-use-other-user";
  for (const page of [1, 2]) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { page }, finished: page === 2 },
      surveyStateSnapshot: serializeSurveyState(
        new SurveyState(surveyId, { singleUseId: "link", userId: "first" })
      ),
      createdAt: page,
    });
  }
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "first-response", quotaFull: false }));
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
  const live = new SurveyState(surveyId, { singleUseId: "link", userId: "second" });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId, onResponseSendingFinished }, live).syncPersistedResponses();

  expect(create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: "first", data: { page: 1 } })
  );
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ responseId: "first-response", data: { page: 2 } })
  );
  // The link has one response, so a second create from the open survey would be rejected.
  expect(live.responseId).toBe("first-response");
  expect(onResponseSendingFinished).not.toHaveBeenCalled();
});

test("a finished response the server accepted is reported even if its queued copy can't be removed", async () => {
  const surveyId = "finished-not-removed";
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 1 }, finished: true },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId, { singleUseId: "link" })),
    createdAt: 1,
  });
  vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue(ok({ id: "response", quotaFull: false }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementationOnce(() => {
    throw new Error("Delete failed");
  });
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  const result = await new ResponseQueue(
    { ...config, surveyId, onResponseSendingFinished },
    new SurveyState(surveyId, { singleUseId: "link" })
  ).syncPersistedResponses();

  expect(result.success).toBe(false);
  expect(onResponseSendingFinished).toHaveBeenCalledOnce();
});

test("a queued page updates the response its single-use link already has, whoever opened the link", async () => {
  const surveyId = "single-use-existing-response";
  // The first page reached the server, but its response id was never saved in this browser.
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 2 }, finished: true },
    surveyStateSnapshot: serializeSurveyState(
      new SurveyState(surveyId, { singleUseId: "link", userId: "first" })
    ),
    createdAt: 1,
  });
  const create = vi.spyOn(ApiClient.prototype, "createResponse");
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
  const live = new SurveyState(surveyId, {
    singleUseId: "link",
    userId: "second",
    responseId: "existing-response",
  });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId, onResponseSendingFinished }, live).syncPersistedResponses();

  // A create would be rejected: the link has its one response, and the page would be dropped for good.
  expect(create).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ responseId: "existing-response", data: { page: 2 } })
  );
  expect(onResponseSendingFinished).not.toHaveBeenCalled();
});

test("a queued page of another link uses the response id saved with that link's progress", async () => {
  const surveyId = "saved-response-id";
  // The first page was created and its id saved with the progress, but not yet on the queued page.
  const first = new SurveyState(surveyId, { singleUseId: "first" });
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 2 }, finished: true },
    surveyStateSnapshot: serializeSurveyState(first),
    createdAt: 1,
  });
  first.updateResponseId("first-response");
  await saveSurveyProgress({
    surveyId,
    blockId: "block",
    responseData: {},
    ttc: {},
    currentVariables: {},
    history: [],
    selectedLanguage: "default",
    surveyStateSnapshot: serializeSurveyState(first),
    updatedAt: Date.now(),
  });
  const create = vi.spyOn(ApiClient.prototype, "createResponse");
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId, { singleUseId: "second" });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, live).syncPersistedResponses();

  expect(create).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ responseId: "first-response", data: { page: 2 } })
  );
  expect(live.responseId).toBeNull();
});

const queueFirstPage = async (surveyId: string, page: string, options: Partial<SurveyState>) => {
  const state = new SurveyState(surveyId, options);
  if (options.displayId) state.updateDisplayId(options.displayId);
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page }, finished: false },
    surveyStateSnapshot: serializeSurveyState(state),
    createdAt: Date.now(),
  });
};

test("queued pages of several users of one single-use link share the response the first one creates", async () => {
  const surveyId = "single-use-several-users";
  await queueFirstPage(surveyId, "first", { singleUseId: "link", userId: "first" });
  await queueFirstPage(surveyId, "second", { singleUseId: "link", userId: "second" });
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "link-response", quotaFull: false }));
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId, { singleUseId: "link", userId: "third" });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, live).syncPersistedResponses();

  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: "first" }));
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ responseId: "link-response", data: { page: "second" } })
  );
});

test("a queued page uses the saved response id of its single-use link, whoever saved it", async () => {
  const surveyId = "saved-by-other-user";
  await queueFirstPage(surveyId, "second", { singleUseId: "link", userId: "second" });
  await saveSurveyProgress({
    surveyId,
    blockId: "block",
    responseData: {},
    ttc: {},
    currentVariables: {},
    history: [],
    selectedLanguage: "default",
    surveyStateSnapshot: serializeSurveyState(
      new SurveyState(surveyId, { singleUseId: "link", userId: "first", responseId: "link-response" })
    ),
    updatedAt: Date.now(),
  });
  const create = vi.spyOn(ApiClient.prototype, "createResponse");
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId, { singleUseId: "other-link" });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, live).syncPersistedResponses();

  expect(create).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ responseId: "link-response" }));
});

test("pages without a display or response id don't join across another display's page", async () => {
  const surveyId = "unidentified-displays";
  await queueFirstPage(surveyId, "one", {});
  await queueFirstPage(surveyId, "two", { displayId: "display" });
  await queueFirstPage(surveyId, "three", {});
  let created = 0;
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockImplementation(async () => ok({ id: `response-${++created}`, quotaFull: false }));
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, new SurveyState(surveyId)).syncPersistedResponses();

  expect(create).toHaveBeenCalledTimes(3);
  expect(update).not.toHaveBeenCalled();
});

test("a retry after a failed sync still knows the response of a single-use link", async () => {
  const surveyId = "single-use-retry";
  await queueFirstPage(surveyId, "first", { singleUseId: "link", userId: "first" });
  await queueFirstPage(surveyId, "second", { singleUseId: "link", userId: "second" });
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockResolvedValue(ok({ id: "link-response", quotaFull: false }));
  const update = vi
    .spyOn(ApiClient.prototype, "updateResponse")
    .mockResolvedValueOnce(err({ code: "internal_server_error", message: "Unavailable", status: 503 }))
    .mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId, { singleUseId: "other-link" });
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };
  const queue = new ResponseQueue({ ...config, surveyId }, live);

  expect((await queue.syncPersistedResponses()).success).toBe(false);
  expect(await queue.syncPersistedResponses()).toEqual({ success: true, syncedCount: 1 });

  expect(create).toHaveBeenCalledOnce();
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ responseId: "link-response", data: { page: "second" } })
  );
});

test("a page of the open survey doesn't split an older attempt without any id", async () => {
  const surveyId = "unidentified-around-live";
  await queueFirstPage(surveyId, "one", {});
  await queueFirstPage(surveyId, "live", { displayId: "display" });
  await queueFirstPage(surveyId, "two", {});
  let created = 0;
  const create = vi
    .spyOn(ApiClient.prototype, "createResponse")
    .mockImplementation(async () => ok({ id: `response-${++created}`, quotaFull: false }));
  const update = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(ok({ quotaFull: false }));
  const live = new SurveyState(surveyId);
  live.updateDisplayId("display");
  const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };

  await new ResponseQueue({ ...config, surveyId }, live).syncPersistedResponses();

  expect(create).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ responseId: "response-1", data: { page: "two" } })
  );
});

test.each(["send", "sync"])(
  "a page queued during a slow %s keeps its response after another link replaces the saved progress",
  async (path) => {
    const surveyId = `slow-first-${path}`;
    const config = { appUrl: "http://localhost", workspaceId: "ws1", retryAttempts: 1, persistOffline: true };
    vi.stubGlobal("navigator", { onLine: path === "send" });
    const queue = new ResponseQueue(
      { ...config, surveyId, displayKey: "first" },
      new SurveyState(surveyId, { singleUseId: "first" })
    );
    let finishCreate = () => {};
    const create = vi
      .spyOn(ApiClient.prototype, "createResponse")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishCreate = () => resolve(ok({ id: "first-response", quotaFull: false }));
          })
      )
      .mockResolvedValue(err({ code: "bad_request", message: "Link already used", status: 409 }));
    const update = vi
      .spyOn(ApiClient.prototype, "updateResponse")
      .mockResolvedValue(ok({ quotaFull: false }));

    queue.add({ data: { page: 1 }, finished: false });
    await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toHaveLength(1));
    const sync = path === "sync" ? queue.syncPersistedResponses() : undefined;
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    queue.add({ data: { page: 2 }, finished: false });
    await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toHaveLength(2));
    vi.stubGlobal("navigator", { onLine: false });
    finishCreate();
    await sync;
    await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toHaveLength(1));

    // Reopened on another link, which no longer has the first link's saved progress.
    _syncLocks.clear();
    const live = new SurveyState(surveyId, { singleUseId: "second" });
    await new ResponseQueue({ ...config, surveyId, displayKey: "second" }, live).syncPersistedResponses();

    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ responseId: "first-response", data: { page: 2 } })
    );
  }
);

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
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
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
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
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
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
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

test("an ID created by an unattributable page stays unproven when its finishing page is retried after a reload", async () => {
  const surveyId = "ambiguous-restored-reload";
  const otherRun = new SurveyState(surveyId);
  for (const page of [1, 2]) {
    await addPendingResponse({
      surveyId,
      responseUpdate: { data: { page }, finished: page === 2 },
      surveyStateSnapshot: serializeSurveyState(otherRun),
      createdAt: page,
    });
  }
  const restored = new SurveyState(surveyId);
  restored.restoredFromProgress = true;
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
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
  vi.spyOn(ApiClient.prototype, "updateResponse")
    .mockResolvedValueOnce(err({ code: "internal_server_error", message: "Unavailable", status: 503 }))
    .mockResolvedValue(ok({ quotaFull: false }));
  expect(await new ResponseQueue(config, restored).syncPersistedResponses()).toEqual({
    success: false,
    syncedCount: 1,
  });
  _syncLocks.clear();

  // After a reload the state knows the ID but not where it came from: only the finishing page's own
  // record can say the ID is unproven.
  const reloaded = new SurveyState(surveyId, { responseId: "other-run-response" });
  expect(await new ResponseQueue(config, reloaded).syncPersistedResponses()).toEqual({
    success: true,
    syncedCount: 1,
  });

  expect(onFinishedResponseAcknowledged).not.toHaveBeenCalled();
});

test("a page queued while an unattributable page's create waits gets the ID with its unproven marker", async () => {
  const surveyId = "ambiguous-restored-queued";
  await addPendingResponse({
    surveyId,
    responseUpdate: { data: { page: 1 }, finished: false },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(surveyId)),
    createdAt: 1,
  });
  const live = new SurveyState(surveyId);
  live.restoredFromProgress = true;
  const config = {
    appUrl: "http://localhost",
    workspaceId: "ws1",
    retryAttempts: 1,
    persistOffline: true,
    surveyId,
  };
  type CreateResult = Awaited<ReturnType<ApiClient["createResponse"]>>;
  let resolveCreate!: (value: CreateResult) => void;
  const create = vi.spyOn(ApiClient.prototype, "createResponse").mockReturnValue(
    new Promise<CreateResult>((resolve) => {
      resolveCreate = resolve;
    })
  );
  vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue(
    err({ code: "internal_server_error", message: "Unavailable", status: 503 })
  );
  const queue = new ResponseQueue(config, live);

  const sync = queue.syncPersistedResponses();
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  // Saved before the create returns, so its own snapshot has neither the ID nor the marker.
  queue.add({ data: { page: 2 }, finished: false });
  await vi.waitFor(async () => expect(await getPendingResponsesStrict(surveyId)).toHaveLength(2));
  resolveCreate(ok({ id: "other-run-response", quotaFull: false }));
  await sync;

  const [queued] = await getPendingResponsesStrict(surveyId);
  expect(queued.surveyStateSnapshot).toMatchObject({ responseId: "other-run-response", ownerUnproven: true });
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
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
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
  const onFinishedResponseAcknowledged = vi.fn<OnFinishedResponseAcknowledged>();
  const onResponseSendingFinished = vi.fn<NonNullable<QueueConfig["onResponseSendingFinished"]>>();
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
  const onResponseCreated = vi.fn<NonNullable<QueueConfig["onResponseCreated"]>>();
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
