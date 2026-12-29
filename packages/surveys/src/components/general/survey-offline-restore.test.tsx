import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import "fake-indexeddb/auto";
import { afterEach, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { ApiClient } from "@/lib/api-client";
import {
  addPendingResponse,
  countPendingResponsesStrict,
  getSurveyProgress,
  saveSurveyProgress,
} from "@/lib/offline-storage";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState, type TRespondent } from "@/lib/survey-state";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

const survey = buildSurvey({
  elements: [{ id: "reason", type: "openText", headline: i18n("Why?"), inputType: "text" }],
});

type TRespondentProps = Partial<Record<keyof TRespondent, string>>;

const mountSurvey = async (
  onResponseCreated = vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>(),
  respondent: TRespondentProps = {}
) => {
  vi.spyOn(ApiClient.prototype, "createDisplay").mockResolvedValue({ ok: true, data: { id: "display" } });
  const onDisplayCreated = vi.fn<NonNullable<SurveyContainerProps["onDisplayCreated"]>>();
  renderSurvey(survey, {
    offlineSupport: true,
    isPreviewMode: false,
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    onDisplayCreated,
    onResponseCreated,
    ...respondent,
  });
  await waitFor(() => expect(onDisplayCreated).toHaveBeenCalledOnce());
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Why?" });
};

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("formbricks-offline");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

const failProgressRequests = () => {
  // Fail the progress read and subsequent snapshot/cleanup requests, leaving the queue available.
  const transaction = IDBDatabase.prototype.transaction;
  return vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
    this: IDBDatabase,
    ...args
  ) {
    const tx = transaction.apply(this, args);
    if (tx.objectStoreNames.contains("surveyProgress")) {
      // Wait until the caller has issued its request so it receives an asynchronous AbortError.
      queueMicrotask(() => tx.abort());
      // Close dropped connections when the test database is deleted.
      this.addEventListener("versionchange", () => this.close());
    }
    return tx;
  });
};

test.each([
  { progress: "unreadable", queuedId: null },
  { progress: "expired", queuedId: "previous" },
  { progress: "missing", queuedId: "previous" },
  { progress: "resumed", queuedId: "previous" },
  { progress: "resumed", queuedId: null },
])(
  "the next answer targets the right response with $progress progress and queued id $queuedId",
  async ({ progress, queuedId }) => {
    const resume = progress === "resumed";
    if (resume || progress === "expired") {
      await saveSurveyProgress({
        surveyId: survey.id,
        blockId: survey.blocks[0].id,
        responseData: {},
        ttc: {},
        currentVariables: {},
        history: [],
        selectedLanguage: "default",
        surveyStateSnapshot: serializeSurveyState(new SurveyState(survey.id, { responseId: "saved" })),
        updatedAt: resume ? Date.now() : 0,
      });
    }
    const data = { reason: "Queued offline" };
    await addPendingResponse({
      surveyId: survey.id,
      responseUpdate: { finished: !resume || queuedId !== null, data, ttc: {}, variables: {} },
      surveyStateSnapshot: serializeSurveyState(new SurveyState(survey.id, { responseId: queuedId })),
      createdAt: Date.now(),
    });
    const createResponse = vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue({
      ok: true,
      data: { id: "created", quotaFull: false },
    });
    const updateResponse = vi.spyOn(ApiClient.prototype, "updateResponse").mockResolvedValue({
      ok: true,
      data: { quotaFull: false },
    });
    const failure = progress === "unreadable" ? failProgressRequests() : undefined;
    const onResponseCreated = vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>();
    const field = await mountSurvey(onResponseCreated);
    expect(field.value).toBe("");
    await waitFor(async () => expect(await countPendingResponsesStrict(survey.id)).toBe(0));
    failure?.mockRestore();
    expect(onResponseCreated).not.toHaveBeenCalled();
    const replayId = queuedId ?? (resume ? "saved" : null);
    const replay = replayId ? updateResponse : createResponse;
    const replayTarget = replayId ? { responseId: replayId } : { displayId: null };
    expect(replay).toHaveBeenCalledWith(expect.objectContaining({ data, ...replayTarget }));

    const answer = { reason: "Next answer" };
    fireEvent.input(field, { target: { value: answer.reason } });
    fireEvent.click(navButton("common.finish"));
    const submit = resume ? updateResponse : createResponse;
    const target = resume ? { responseId: "saved" } : { displayId: "display" };
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(expect.objectContaining({ data: answer, ...target }))
    );
  }
);

test("a survey without saved progress creates a display", async () => {
  const field = await mountSurvey();
  expect(field.disabled).toBe(false);
});

test("a failed database open still creates a display", async () => {
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, "open").mockImplementationOnce((name) => {
    const request = open(name);
    request.addEventListener("upgradeneeded", () => request.transaction?.abort());
    return request;
  });

  const field = await mountSurvey();
  expect(field.disabled).toBe(false);
});

const saveUnfinishedProgress = (respondent: TRespondentProps) =>
  saveSurveyProgress({
    surveyId: survey.id,
    blockId: survey.blocks[0].id,
    responseData: { reason: "First person's answer" },
    ttc: {},
    currentVariables: {},
    history: [],
    selectedLanguage: "default",
    surveyStateSnapshot: serializeSurveyState(
      new SurveyState(survey.id, { ...respondent, responseId: "first-response" })
    ),
    updatedAt: Date.now(),
  });

test.each<{ link: string; saved: TRespondentProps; opened: TRespondentProps }>([
  { link: "another single-use link", saved: { singleUseId: "first" }, opened: { singleUseId: "second" } },
  { link: "another personal link", saved: { contactId: "first" }, opened: { contactId: "second" } },
  { link: "a link for another user ID", saved: { userId: "first" }, opened: { userId: "second" } },
  { link: "the multi-use link", saved: { singleUseId: "first" }, opened: {} },
  { link: "a single-use link after the multi-use link", saved: {}, opened: { singleUseId: "second" } },
])(
  "$link opens empty without touching the saved progress, and answers its own response",
  async ({ saved, opened }) => {
    await saveUnfinishedProgress(saved);
    const before = await getSurveyProgress(survey.id);
    const createResponse = vi
      .spyOn(ApiClient.prototype, "createResponse")
      .mockResolvedValue({ ok: true, data: { id: "second-response", quotaFull: false } });
    const updateResponse = vi.spyOn(ApiClient.prototype, "updateResponse");

    // The display and its id are saved into the progress entry, so mounting is what could overwrite it.
    const field = await mountSurvey(undefined, opened);
    expect(field.value).toBe("");
    expect(await getSurveyProgress(survey.id)).toEqual(before);

    fireEvent.input(field, { target: { value: "Second person's answer" } });
    fireEvent.click(navButton("common.finish"));
    await waitFor(() =>
      expect(createResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { reason: "Second person's answer" },
          singleUseId: opened.singleUseId ?? null,
          contactId: opened.contactId ?? null,
          userId: opened.userId ?? null,
        })
      )
    );
    expect(updateResponse).not.toHaveBeenCalled();
  }
);

test("the same single-use link restores its own progress", async () => {
  await saveUnfinishedProgress({ singleUseId: "first" });
  const updateResponse = vi
    .spyOn(ApiClient.prototype, "updateResponse")
    .mockResolvedValue({ ok: true, data: { quotaFull: false } });
  renderSurvey(survey, {
    offlineSupport: true,
    isPreviewMode: false,
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    singleUseId: "first",
  });

  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Why?" }).value).toBe(
      "First person's answer"
    )
  );
  fireEvent.click(navButton("common.finish"));
  await waitFor(() =>
    expect(updateResponse).toHaveBeenCalledWith(expect.objectContaining({ responseId: "first-response" }))
  );
});

test("leaving offline still warns about another respondent's queued answers", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await saveUnfinishedProgress({ singleUseId: "first" });
  await addPendingResponse({
    surveyId: survey.id,
    responseUpdate: { finished: false, data: { reason: "Queued offline" }, ttc: {}, variables: {} },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(survey.id, { singleUseId: "first" })),
    createdAt: Date.now(),
  });
  renderSurvey(survey, {
    offlineSupport: true,
    isPreviewMode: false,
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    singleUseId: "second",
  });

  await waitFor(() => {
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
  });
});
