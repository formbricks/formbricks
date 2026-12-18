import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import {
  ENDING_ID,
  buildSurvey,
  i18n,
  navButton,
  renderSurvey,
  screen,
} from "./__fixtures__/rendered-survey";

/**
 * Endings recall the response ID the server acknowledged (ENG-6864): the ending copy and the
 * redirect URL resolve `#recall:responseId/...#`, and fall back at once when the ID is not known yet.
 * Real survey tree; only storage and the API are mocked.
 */

const storage = vi.hoisted(() => ({
  addPendingResponse: vi.fn(),
  countPendingResponses: vi.fn(),
  getPendingResponses: vi.fn(),
  removePendingResponse: vi.fn(),
  clearSurveyProgress: vi.fn(),
  getSurveyProgress: vi.fn(),
  patchSurveyProgressSnapshot: vi.fn(),
  saveSurveyProgress: vi.fn(),
}));

const api = vi.hoisted(() => ({
  createDisplay: vi.fn(),
  createResponse: vi.fn(),
  updateResponse: vi.fn(),
  getResponseIdByDisplayId: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  ApiClient: vi.fn(function ApiClient() {
    return api;
  }),
}));

vi.mock("@/lib/offline-storage", () => ({
  ...storage,
  countPendingResponsesStrict: storage.countPendingResponses,
  getPendingResponsesStrict: storage.getPendingResponses,
  removePendingResponseStrict: storage.removePendingResponse,
}));

const network = vi.hoisted(() => ({ online: true }));

vi.mock("@/lib/use-online-status", () => ({ useOnlineStatus: () => network.online }));

beforeEach(() => {
  vi.clearAllMocks();
  network.online = true;
  storage.addPendingResponse.mockResolvedValue(1);
  storage.countPendingResponses.mockResolvedValue(0);
  storage.getPendingResponses.mockResolvedValue([]);
  storage.removePendingResponse.mockResolvedValue(undefined);
  storage.clearSurveyProgress.mockResolvedValue(undefined);
  storage.getSurveyProgress.mockResolvedValue(null);
  storage.patchSurveyProgressSnapshot.mockResolvedValue(undefined);
  storage.saveSurveyProgress.mockResolvedValue(undefined);
  api.createDisplay.mockResolvedValue({ ok: true, data: { id: "display-created" } });
  api.createResponse.mockResolvedValue({ ok: true, data: { id: "response-created" } });
  api.updateResponse.mockResolvedValue({ ok: true, data: { quotaFull: false } });
  api.getResponseIdByDisplayId.mockResolvedValue({ ok: true, data: { responseId: null } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const QUESTION = "How was it?";
const TOKEN = "#recall:responseId/fallback:none#";
const REDIRECT = `https://example.com/thanks?rid=${TOKEN}`;

const textQuestion = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: i18n(headline),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

const redirectEnding = { id: ENDING_ID, type: "redirectToUrl", url: REDIRECT, label: "Redirect" };

const endScreenEnding = {
  id: ENDING_ID,
  type: "endScreen",
  headline: i18n(`Your ID: ${TOKEN}`),
  subheader: i18n(`Quote ${TOKEN} when you write to us`),
  buttonLabel: i18n(`Continue with ${TOKEN}`),
  buttonLink: REDIRECT,
};

// The response queue serialises requests per survey id across mounts, so a create a test leaves
// unanswered would hold up the next test's survey if they shared an id.
let surveyCount = 0;
const nextSurveyId = () => `survey${(++surveyCount).toString().padStart(20, "0")}`;

const oneQuestion = (ending: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  buildSurvey({
    id: nextSurveyId(),
    elements: [textQuestion("how", QUESTION)],
    endings: [ending],
    ...overrides,
  });

/** A live survey whose ending waits for the server's acknowledgment, as every real host sets up. */
const live = (overrides: Partial<SurveyContainerProps> = {}): Partial<SurveyContainerProps> => ({
  isPreviewMode: false,
  appUrl: "http://localhost:3000",
  workspaceId: "ws1234567890123456789012",
  getSetIsResponseSendingFinished: vi.fn(),
  onOpenExternalURL: vi.fn(),
  ...overrides,
});

const field = async (headline: string): Promise<HTMLInputElement> => {
  const label = (await screen.findAllByText(headline))[0];
  const input = label.closest("form")?.querySelector<HTMLInputElement>("input, textarea");
  if (!input) throw new Error(`no field for "${headline}"`);
  return input;
};

const answerAndFinish = async () => {
  fireEvent.input(await field(QUESTION), { target: { value: "great" } });
  fireEvent.click(navButton("common.finish"));
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe("Response ID on endings", () => {
  test("the redirect URL carries the ID of the response just saved", async () => {
    const props = live();
    renderSurvey(oneQuestion(redirectEnding), props);

    await answerAndFinish();

    await waitFor(() =>
      expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=response-created")
    );
    expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
  });

  test("the ending headline, subheader and button text show the same ID", async () => {
    renderSurvey(oneQuestion(endScreenEnding), live());

    await answerAndFinish();

    expect(await screen.findByText("Your ID: response-created")).toBeTruthy();
    expect(screen.getByText("Quote response-created when you write to us")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue with response-created" })).toBeTruthy();
  });

  test("the ending button link carries the ID", async () => {
    const props = live();
    renderSurvey(oneQuestion(endScreenEnding), props);

    await answerAndFinish();
    fireEvent.click(await screen.findByRole("button", { name: "Continue with response-created" }));

    expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=response-created");
  });

  test("a response this mount only updates shows its ID once the server takes the update", async () => {
    const props = live({ singleUseId: "single-use-1", singleUseResponseId: "response-single-use" });
    renderSurvey(oneQuestion(redirectEnding), props);

    await answerAndFinish();

    await waitFor(() =>
      expect(props.onOpenExternalURL).toHaveBeenCalledWith(
        "https://example.com/thanks?rid=response-single-use"
      )
    );
    expect(api.createResponse).not.toHaveBeenCalled();
  });

  test("an ID not known yet redirects at once with the fallback, and the late ID never redirects again", async () => {
    const create = deferred<{ ok: true; data: { id: string } }>();
    api.createResponse.mockReturnValueOnce(create.promise);
    // No acknowledgment gate: the ending is shown, and the redirect fires, before the server answers.
    const onOpenExternalURL = vi.fn();
    const props = live({
      getSetIsResponseSendingFinished: undefined,
      onResponseCreated: vi.fn(),
      onOpenExternalURL,
    });
    renderSurvey(oneQuestion(redirectEnding), props);

    await answerAndFinish();

    await waitFor(() =>
      expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=none")
    );

    create.resolve({ ok: true, data: { id: "response-late" } });
    // The host hears of the acknowledgment from the same handler that hands the ID to the ending;
    // waitFor runs inside act, so the ending's re-render and effects are flushed when it returns.
    await waitFor(() => expect(props.onResponseCreated).toHaveBeenCalledWith("response-late"));

    expect(onOpenExternalURL.mock.calls).toStrictEqual([["https://example.com/thanks?rid=none"]]);
  });

  test("a redirect URL that is unsafe until the ID arrives redirects once the ID makes it valid", async () => {
    const create = deferred<{ ok: true; data: { id: string } }>();
    api.createResponse.mockReturnValueOnce(create.promise);
    // Without the ID the URL resolves to `https://`, which the safety check refuses.
    const unsafeUntilId = { ...redirectEnding, url: "https://#recall:responseId/fallback:#" };
    const props = live({ getSetIsResponseSendingFinished: undefined });
    renderSurvey(oneQuestion(unsafeUntilId), props);

    await answerAndFinish();
    await waitFor(() => expect(api.createResponse).toHaveBeenCalled());
    expect(props.onOpenExternalURL).not.toHaveBeenCalled();

    create.resolve({ ok: true, data: { id: "response-late" } });

    await waitFor(() => expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://response-late"));
    expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
  });

  test("an ending shown before the ID arrives renders the fallback, then the late ID", async () => {
    const create = deferred<{ ok: true; data: { id: string } }>();
    api.createResponse.mockReturnValueOnce(create.promise);
    renderSurvey(oneQuestion(endScreenEnding), live({ getSetIsResponseSendingFinished: undefined }));

    await answerAndFinish();

    expect(await screen.findByText("Your ID: none")).toBeTruthy();

    create.resolve({ ok: true, data: { id: "response-late" } });

    expect(await screen.findByText("Your ID: response-late")).toBeTruthy();
  });

  test("a restarted survey never shows the previous run's ID", async () => {
    renderSurvey(oneQuestion(endScreenEnding), live());
    await answerAndFinish();
    expect(await screen.findByText("Your ID: response-created")).toBeTruthy();
    cleanup();

    // The second run's response is not acknowledged yet.
    api.createResponse.mockReturnValueOnce(new Promise(() => {}));
    renderSurvey(oneQuestion(endScreenEnding), live({ getSetIsResponseSendingFinished: undefined }));
    await answerAndFinish();

    expect(await screen.findByText("Your ID: none")).toBeTruthy();
    expect(screen.queryByText("Your ID: response-created")).toBeNull();
  });

  describe("offline, with offline support", () => {
    // The response is kept in IndexedDB and no acknowledgment can arrive: the ending must not wait
    // for the ID, even on a host that gates the ending on the server's acknowledgment.
    beforeEach(() => {
      network.online = false;
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      api.createResponse.mockReturnValue(new Promise(() => {}));
    });

    test("the redirect fires at once with the fallback", async () => {
      const props = live({ offlineSupport: true });
      renderSurvey(oneQuestion(redirectEnding), props);

      await answerAndFinish();

      await waitFor(() =>
        expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=none")
      );
      expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
    });

    test("the ending renders at once with the fallback", async () => {
      renderSurvey(oneQuestion(endScreenEnding), live({ offlineSupport: true }));

      await answerAndFinish();

      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      expect(screen.getByText("common.response_saved_offline")).toBeTruthy();
    });
  });

  describe("a completed offline response reloaded with its saved ID", () => {
    const resumeOnEnding = (surveyId: string) => {
      const snapshot = serializeSurveyState(new SurveyState(surveyId, { responseId: "response-saved" }));
      storage.getSurveyProgress.mockResolvedValue({
        surveyId,
        blockId: ENDING_ID,
        responseData: { how: "great" },
        ttc: {},
        currentVariables: {},
        history: ["block-0"],
        selectedLanguage: "default",
        surveyStateSnapshot: snapshot,
        updatedAt: Date.now(),
      });
      storage.countPendingResponses.mockResolvedValue(1);
      storage.getPendingResponses.mockResolvedValue([
        {
          id: 1,
          surveyId,
          responseUpdate: { finished: true, data: { how: "great" }, ttc: {}, variables: {} },
          surveyStateSnapshot: snapshot,
          createdAt: Date.now(),
        },
      ]);
    };

    test("shows the ID once the reconnect sync has updated the response", async () => {
      const survey = oneQuestion(endScreenEnding);
      resumeOnEnding(survey.id);
      renderSurvey(survey, live({ offlineSupport: true }));

      expect(await screen.findByText("Your ID: response-saved")).toBeTruthy();
      expect(api.updateResponse).toHaveBeenCalledWith(
        expect.objectContaining({ responseId: "response-saved", finished: true })
      );
      expect(api.createResponse).not.toHaveBeenCalled();
    });

    test("keeps the fallback while the server has not taken the update", async () => {
      api.updateResponse.mockResolvedValue({ ok: false, error: { status: 500, message: "down" } });
      const survey = oneQuestion(endScreenEnding);
      resumeOnEnding(survey.id);
      // No acknowledgment gate, so the ending shows while the sync fails.
      renderSurvey(survey, live({ offlineSupport: true, getSetIsResponseSendingFinished: undefined }));

      // The restored snapshot names the ID, but only the server's acceptance acknowledges it.
      await waitFor(() => expect(api.updateResponse).toHaveBeenCalled());
      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      expect(screen.queryByText("Your ID: response-saved")).toBeNull();
    });
  });

  test("the preview always shows the fallback", async () => {
    renderSurvey(oneQuestion(endScreenEnding), live({ isPreviewMode: true }));

    await answerAndFinish();

    expect(await screen.findByText("Your ID: none")).toBeTruthy();
    expect(api.createResponse).not.toHaveBeenCalled();
  });

  test("a declared hidden field named responseId still wins", async () => {
    const survey = oneQuestion(endScreenEnding, {
      hiddenFields: { enabled: true, fieldIds: ["responseId"] },
      embeddedFields: [
        {
          field: { name: "responseId", source: "ingested", dataType: "string" },
          link: { storageKey: "responseId" },
        },
      ],
    });
    renderSurvey(survey, live({ hiddenFieldsRecord: { responseId: "from-the-url" } }));

    await answerAndFinish();

    expect(await screen.findByText("Your ID: from-the-url")).toBeTruthy();
  });

  test("a question headline never resolves the ID, even after it is acknowledged", async () => {
    const survey = buildSurvey({
      id: nextSurveyId(),
      elements: [textQuestion("how", QUESTION), textQuestion("more", `More for ${TOKEN}?`)],
      endings: [endScreenEnding],
    });
    const props = live({ onResponseCreated: vi.fn() });
    renderSurvey(survey, props);

    fireEvent.input(await field(QUESTION), { target: { value: "great" } });
    fireEvent.click(navButton("common.next"));
    // The acknowledgment lands (and, inside waitFor's act, re-renders the survey) before the headline
    // is read, so a block given the ending's recall map would show the ID by now.
    await waitFor(() => expect(props.onResponseCreated).toHaveBeenCalledWith("response-created"));

    expect((await screen.findAllByText("More for none?")).length).toBeGreaterThan(0);
    expect(screen.queryByText("More for response-created?")).toBeNull();
  });
});
