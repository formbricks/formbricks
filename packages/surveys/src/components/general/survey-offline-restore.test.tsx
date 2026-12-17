import { cleanup, waitFor } from "@testing-library/preact";
import "fake-indexeddb/auto";
import { afterEach, expect, test, vi } from "vitest";
import { ApiClient } from "@/lib/api-client";
import { addPendingResponse, countPendingResponsesStrict } from "@/lib/offline-storage";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import { buildSurvey, i18n, renderSurvey } from "./__fixtures__/rendered-survey";

const survey = buildSurvey({
  elements: [{ id: "reason", type: "openText", headline: i18n("Why?"), inputType: "text" }],
});

const mountSurvey = () => {
  vi.spyOn(ApiClient.prototype, "createDisplay").mockResolvedValue({ ok: true, data: { id: "display" } });
  const onDisplayCreated = vi.fn();
  renderSurvey(survey, {
    offlineSupport: true,
    isPreviewMode: false,
    appUrl: "http://localhost:3000",
    workspaceId: "ws1234567890123456789012",
    onDisplayCreated,
  });
  return onDisplayCreated;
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

  // Abort after get returns a request so IndexedDB reports the failure asynchronously.
  const get = IDBObjectStore.prototype.get;
  vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: IDBObjectStore, key) {
    const request = get.call(this, key);
    if (this.name === "surveyProgress") {
      this.transaction.abort();
      // The storage layer drops failed connections, so close them before deleting the test database.
      this.transaction.db.addEventListener("versionchange", () => this.transaction.db.close());
    }
    return request;
  });

  const onDisplayCreated = mountSurvey();
  await waitFor(() => expect(onDisplayCreated).toHaveBeenCalledOnce());
  await waitFor(() => expect(createResponse).toHaveBeenCalledWith(expect.objectContaining({ data })));
  await waitFor(async () => expect(await countPendingResponsesStrict(survey.id)).toBe(0));
});

test("a survey without saved progress creates a display", async () => {
  const onDisplayCreated = mountSurvey();
  await waitFor(() => expect(onDisplayCreated).toHaveBeenCalledOnce());
});

test("a failed database open still creates a display", async () => {
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, "open").mockImplementationOnce((name) => {
    const request = open(name);
    request.addEventListener("upgradeneeded", () => request.transaction?.abort());
    return request;
  });

  const onDisplayCreated = mountSurvey();
  await waitFor(() => expect(onDisplayCreated).toHaveBeenCalledOnce());
});
