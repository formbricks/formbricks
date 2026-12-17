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
      createdAt: page,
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
