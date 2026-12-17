import { cleanup, waitFor } from "@testing-library/preact";
import "fake-indexeddb/auto";
import { afterEach, expect, test, vi } from "vitest";
import { ApiClient } from "@/lib/api-client";
import { addPendingResponse, countPendingResponsesStrict } from "@/lib/offline-storage";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import { buildSurvey, i18n, renderSurvey, screen } from "./__fixtures__/rendered-survey";

const survey = buildSurvey({
  elements: [{ id: "reason", type: "openText", headline: i18n("Why?"), inputType: "text" }],
});

const mountSurvey = async () => {
  vi.spyOn(ApiClient.prototype, "createDisplay").mockResolvedValue({ ok: true, data: { id: "display" } });
  const onDisplayCreated = vi.fn();
  renderSurvey(survey, {
    offlineSupport: true,
    isPreviewMode: false,
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    onDisplayCreated,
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

test("a failed progress read still creates a display and syncs the queued answer", async () => {
  const data = { reason: "Queued offline" };
  await addPendingResponse({
    surveyId: survey.id,
    responseUpdate: { finished: true, data, ttc: {}, variables: {} },
    surveyStateSnapshot: serializeSurveyState(new SurveyState(survey.id)),
    createdAt: Date.now(),
  });
  const createResponse = vi.spyOn(ApiClient.prototype, "createResponse").mockResolvedValue({
    ok: true,
    data: { id: "response", quotaFull: false },
  });

  // Fail the progress read and subsequent snapshot/cleanup requests, leaving the queue available.
  const transaction = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, ...args) {
    const tx = transaction.apply(this, args);
    if (tx.objectStoreNames.contains("surveyProgress")) {
      // Wait until the caller has issued its request so it receives an asynchronous AbortError.
      queueMicrotask(() => tx.abort());
      // Close dropped connections when the test database is deleted.
      this.addEventListener("versionchange", () => this.close());
    }
    return tx;
  });

  const field = await mountSurvey();
  // A queued answer belongs to the previous response, never to the new respondent's form.
  expect(field.value).toBe("");
  await waitFor(() => expect(createResponse).toHaveBeenCalledWith(expect.objectContaining({ data })));
  await waitFor(async () => expect(await countPendingResponsesStrict(survey.id)).toBe(0));
});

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
