import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { ApiClient } from "./api-client";
import { addPendingResponse } from "./offline-storage";
import { serializeSurveyState } from "./response-payload";
import { ResponseQueue, _syncLocks } from "./response-queue";
import type { QueueConfig } from "./response-queue-state";
import { SurveyState } from "./survey-state";

const config = {
  appUrl: "https://survey.example",
  workspaceId: "workspace",
  surveyId: "survey",
  retryAttempts: 4,
};
const send = vi.fn<typeof fetch>();
const rateLimited = (retryAfter?: string) =>
  Response.json(
    { message: "Too many requests" },
    {
      status: 429,
      headers: retryAfter ? { "Retry-After": retryAfter } : {},
    }
  );
const saved = () => Response.json({ data: { id: "response", quotaFull: false } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  _syncLocks.clear();
});

test("a response waits the full Retry-After minute and saves automatically", async () => {
  send.mockResolvedValueOnce(rateLimited("60")).mockResolvedValueOnce(saved());
  const onResponseSaved = vi.fn<NonNullable<QueueConfig["onResponseSaved"]>>();
  const queue = new ResponseQueue({ ...config, onResponseSaved }, new SurveyState("survey"));
  queue.add({ data: { answer: "yes" }, finished: true });

  // Restart can wait on a rebuilt queue while the first one owns the save.
  const settled = vi.fn<(outcome: unknown) => void>();
  void new ResponseQueue(config, new SurveyState("survey"))
    .waitUntilSent()
    .then(() => settled("sent"), settled);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(50);
  expect(settled).toHaveBeenCalledWith("sent");
  expect(onResponseSaved).toHaveBeenCalledExactlyOnceWith({ responseId: "response", finished: true });
});

test("a second 429 beyond a minute of waiting leaves the answer for manual Retry", async () => {
  send
    .mockResolvedValueOnce(rateLimited("40"))
    .mockResolvedValueOnce(rateLimited("21"))
    .mockResolvedValueOnce(saved());
  const onResponseSendingFailed = vi.fn<NonNullable<QueueConfig["onResponseSendingFailed"]>>();
  const queue = new ResponseQueue({ ...config, onResponseSendingFailed }, new SurveyState("survey"));
  const answer = { data: { answer: "yes" }, finished: true };
  queue.add(answer);

  await vi.advanceTimersByTimeAsync(61_000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(onResponseSendingFailed).toHaveBeenCalledExactlyOnceWith(
    answer,
    TResponseErrorCodesEnum.ResponseSendingError
  );
  await expect(queue.processQueue()).resolves.toEqual({ success: true });
  expect(send).toHaveBeenCalledTimes(3);
});

test.each([null, "null"])(
  "a display retries a gateway 429 with body %j at its HTTP date and returns one display",
  async (body) => {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    send
      .mockResolvedValueOnce(
        new Response(body, {
          status: 429,
          headers: { "Retry-After": "Thu, 01 Jan 2026 00:00:12 GMT" },
        })
      )
      .mockResolvedValueOnce(Response.json({ data: { id: "display" } }));
    const created = new ApiClient(config).createDisplay({ surveyId: "survey" });

    await vi.advanceTimersByTimeAsync(11_999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await expect(created).resolves.toEqual({ ok: true, data: { id: "display" } });
  }
);

test("replaying an offline response retries its rate-limited update", async () => {
  vi.useRealTimers();
  const state = new SurveyState("offline", { responseId: "existing" });
  await addPendingResponse({
    surveyId: state.surveyId,
    responseUpdate: { data: { answer: "yes" }, finished: true },
    surveyStateSnapshot: serializeSurveyState(state),
    createdAt: Date.now(),
  });
  send.mockResolvedValueOnce(rateLimited("0")).mockResolvedValueOnce(saved());
  const queue = new ResponseQueue({ ...config, surveyId: state.surveyId, persistOffline: true }, state);
  await expect(queue.syncPersistedResponses()).resolves.toEqual({ success: true, syncedCount: 1 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(
    expect.stringContaining("/responses/existing"),
    expect.objectContaining({ method: "PUT" })
  );
});

test.each(["-1", "abc 1", "Mon, 1"])(
  "missing or invalid Retry-After (%s) keeps exponential backoff",
  async (invalid) => {
    send
      .mockResolvedValueOnce(rateLimited())
      .mockResolvedValueOnce(rateLimited(invalid))
      .mockResolvedValueOnce(saved());
    const queue = new ResponseQueue(config, new SurveyState("survey"));
    queue.add({ data: { answer: "yes" }, finished: true });

    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(queue.getUnsentData()).toEqual({});
  }
);

test("waiting to restart still allows the next page to save after a minute's pause", async () => {
  send
    .mockResolvedValueOnce(rateLimited("60"))
    .mockResolvedValueOnce(saved())
    .mockResolvedValueOnce(rateLimited("40"))
    .mockResolvedValueOnce(saved());
  const queue = new ResponseQueue(config, new SurveyState("survey"));
  queue.add({ data: { first: "a" }, finished: false });
  queue.add({ data: { second: "b" }, finished: true });
  const settled = vi.fn<(outcome: unknown) => void>();
  void queue.waitUntilSent().then(() => settled("sent"), settled);

  await vi.advanceTimersByTimeAsync(99_999);
  expect(send).toHaveBeenCalledTimes(3);
  expect(settled).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(50);
  expect(settled).toHaveBeenCalledWith("sent");
});

test("a retryable gateway error also respects Retry-After", async () => {
  send
    .mockResolvedValueOnce(new Response("Busy", { status: 503, headers: { "Retry-After": "10" } }))
    .mockResolvedValueOnce(saved());
  const queue = new ResponseQueue(config, new SurveyState("survey"));
  queue.add({ data: { answer: "yes" }, finished: true });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
});

const restoreAnswer = async (state: SurveyState) => {
  const responseUpdate = { data: { answer: "yes" }, finished: true };
  await addPendingResponse({
    surveyId: state.surveyId,
    responseUpdate,
    surveyStateSnapshot: serializeSurveyState(state),
    createdAt: Date.now(),
  });
  const onResponseSendingFailed = vi.fn<NonNullable<QueueConfig["onResponseSendingFailed"]>>();
  const queue = new ResponseQueue(
    { ...config, surveyId: state.surveyId, persistOffline: true, onResponseSendingFailed },
    state
  );
  return { queue, responseUpdate, onResponseSendingFailed };
};

test.each([false, true])(
  "an exhausted replay offers manual Retry for the live answer (earlier display: %s)",
  async (older) => {
    vi.useRealTimers();
    const state = new SurveyState("replay", { responseId: "live" });
    if (older) {
      await addPendingResponse({
        surveyId: state.surveyId,
        responseUpdate: { data: { answer: "older" }, finished: true },
        surveyStateSnapshot: serializeSurveyState(new SurveyState("replay", { responseId: "older" })),
        createdAt: Date.now() - 1,
      });
    }
    const { queue, responseUpdate, onResponseSendingFailed } = await restoreAnswer(state);
    send.mockResolvedValueOnce(rateLimited("61")).mockImplementation(async () => saved());
    await expect(queue.syncPersistedResponses()).resolves.toEqual({ success: false, syncedCount: 0 });
    expect(onResponseSendingFailed).toHaveBeenCalledExactlyOnceWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingError
    );
    expect(await queue.getPendingCount()).toBe(older ? 2 : 1);
    await expect(queue.retry()).resolves.toMatchObject({ success: true });
    expect(await queue.getPendingCount()).toBe(0);
  }
);

test("a rejected manual Retry of a restored answer reports the permanent error", async () => {
  vi.useRealTimers();
  const state = new SurveyState("rejected", { responseId: "live" });
  const { queue, responseUpdate, onResponseSendingFailed } = await restoreAnswer(state);
  send.mockResolvedValueOnce(rateLimited("61")).mockResolvedValueOnce(Response.json({}, { status: 400 }));
  await queue.syncPersistedResponses();
  await expect(queue.retry()).resolves.toMatchObject({ success: false });
  expect(onResponseSendingFailed).toHaveBeenLastCalledWith(
    responseUpdate,
    TResponseErrorCodesEnum.ResponseSendingErrorPermanent
  );
});

test.each([false, true])(
  "a transient failure after a rate-limited replay still offers Retry (404 fallback: %s)",
  async (fallback) => {
    vi.useRealTimers();
    const { queue, responseUpdate, onResponseSendingFailed } = await restoreAnswer(
      new SurveyState(fallback ? "missing" : "unavailable", { responseId: "live" })
    );
    send.mockResolvedValueOnce(rateLimited("0"));
    if (fallback) send.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    send.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await queue.syncPersistedResponses();
    expect(onResponseSendingFailed).toHaveBeenCalledExactlyOnceWith(
      responseUpdate,
      TResponseErrorCodesEnum.ResponseSendingError
    );
  }
);
