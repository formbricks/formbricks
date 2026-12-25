import {
  apiClientMocks as api,
  resetSurveyServices,
  offlineStorageMocks as storage,
} from "./__mocks__/survey-services";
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

beforeEach(resetSurveyServices);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const QUESTION = "How was it?";
const MORE = "Anything else?";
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
  getSetIsResponseSendingFinished:
    vi.fn<NonNullable<SurveyContainerProps["getSetIsResponseSendingFinished"]>>(),
  onOpenExternalURL: vi.fn<NonNullable<SurveyContainerProps["onOpenExternalURL"]>>(),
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

const twoQuestions = (ending: Record<string, unknown>) =>
  buildSurvey({
    id: nextSurveyId(),
    elements: [textQuestion("how", QUESTION), textQuestion("more", MORE)],
    endings: [ending],
  });

/** Answers the first page and waits until the server has created the response from it. */
const answerFirstPage = async (props: Partial<SurveyContainerProps>) => {
  fireEvent.input(await field(QUESTION), { target: { value: "great" } });
  fireEvent.click(navButton("common.next"));
  await waitFor(() => expect(props.onResponseCreated).toHaveBeenCalledWith("response-created"));
};

const answerLastPageAndFinish = async () => {
  fireEvent.input(await field(MORE), { target: { value: "more" } });
  fireEvent.click(navButton("common.finish"));
};

const goOffline = () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const deferResponseCreation = () => {
  const create = deferred<Awaited<ReturnType<typeof api.createResponse>>>();
  api.createResponse.mockReturnValueOnce(create.promise);
  return () => create.resolve({ ok: true, data: { id: "response-late", quotaFull: false } });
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

  test("a quota that ends the survey early redirects with the ID of the response it finished", async () => {
    // The server marks the response finished when an endSurvey quota fills, although the page sent
    // finished: false (modules/ee/quotas/lib/utils.ts).
    api.createResponse.mockResolvedValue({
      ok: true,
      data: {
        id: "response-created",
        quotaFull: true,
        quota: { id: "quota-1", action: "endSurvey", endingCardId: ENDING_ID },
      },
    });
    const props = live();
    renderSurvey(twoQuestions(redirectEnding), props);

    fireEvent.input(await field(QUESTION), { target: { value: "great" } });
    fireEvent.click(navButton("common.next"));

    await waitFor(() =>
      expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=response-created")
    );
    expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
  });

  test("an ID not known yet redirects at once with the fallback, and the late ID never redirects again", async () => {
    const acknowledgeCreate = deferResponseCreation();
    // No acknowledgment gate: the ending is shown, and the redirect fires, before the server answers.
    const onOpenExternalURL = vi.fn<NonNullable<SurveyContainerProps["onOpenExternalURL"]>>();
    const props = live({
      getSetIsResponseSendingFinished: undefined,
      onResponseCreated: vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>(),
      onOpenExternalURL,
    });
    renderSurvey(oneQuestion(redirectEnding), props);

    await answerAndFinish();

    await waitFor(() =>
      expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=none")
    );

    acknowledgeCreate();
    // The host hears of the acknowledgment from the same handler that hands the ID to the ending;
    // waitFor runs inside act, so the ending's re-render and effects are flushed when it returns.
    await waitFor(() => expect(props.onResponseCreated).toHaveBeenCalledWith("response-late"));

    expect(onOpenExternalURL.mock.calls).toStrictEqual([["https://example.com/thanks?rid=none"]]);
  });

  test("a redirect URL that is unsafe until the ID arrives redirects once the ID makes it valid", async () => {
    const acknowledgeCreate = deferResponseCreation();
    // Without the ID the URL resolves to `https://`, which the safety check refuses.
    const unsafeUntilId = { ...redirectEnding, url: "https://#recall:responseId/fallback:#" };
    const props = live({ getSetIsResponseSendingFinished: undefined });
    renderSurvey(oneQuestion(unsafeUntilId), props);

    await answerAndFinish();
    await waitFor(() => expect(api.createResponse).toHaveBeenCalled());
    expect(props.onOpenExternalURL).not.toHaveBeenCalled();

    acknowledgeCreate();

    await waitFor(() => expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://response-late"));
    expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
  });

  test("an ending shown before the ID arrives renders the fallback, then the late ID", async () => {
    const acknowledgeCreate = deferResponseCreation();
    renderSurvey(oneQuestion(endScreenEnding), live({ getSetIsResponseSendingFinished: undefined }));

    await answerAndFinish();

    expect(await screen.findByText("Your ID: none")).toBeTruthy();

    acknowledgeCreate();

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
      goOffline();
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

  test("a response a restored form's unattributable page creates is saved to progress as unproven", async () => {
    // Queued before any display or response ID: another offline run of the survey could have queued it.
    const survey = oneQuestion(endScreenEnding);
    const snapshot = serializeSurveyState(new SurveyState(survey.id));
    storage.getSurveyProgress.mockResolvedValue({
      surveyId: survey.id,
      blockId: ENDING_ID,
      responseData: { how: "great" },
      ttc: {},
      currentVariables: {},
      history: ["block-0"],
      selectedLanguage: "default",
      surveyStateSnapshot: snapshot,
      updatedAt: Date.now(),
    });
    storage.countPendingResponsesStrict.mockResolvedValue(1);
    storage.getPendingResponsesStrict.mockResolvedValue([
      {
        id: 1,
        surveyId: survey.id,
        responseUpdate: { finished: true, data: { how: "great" }, ttc: {}, variables: {} },
        surveyStateSnapshot: snapshot,
        createdAt: Date.now(),
      },
    ]);
    renderSurvey(survey, live({ offlineSupport: true }));

    // A reload must not trust the ID: the saved progress keeps the marker with it.
    await waitFor(() =>
      expect(storage.patchSurveyProgressSnapshot).toHaveBeenCalledWith(
        survey.id,
        expect.anything(),
        { responseId: "response-created", ownerUnproven: true },
        expect.anything()
      )
    );
    expect(await screen.findByText("Your ID: none")).toBeTruthy();
  });

  describe("a completed offline response reloaded with its saved ID", () => {
    const resumeOnEnding = (surveyId: string, pendingResponseId = "response-saved") => {
      const snapshot = serializeSurveyState(new SurveyState(surveyId, { responseId: "response-saved" }));
      const pendingSnapshot = serializeSurveyState(
        new SurveyState(surveyId, { responseId: pendingResponseId })
      );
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
      storage.countPendingResponsesStrict.mockResolvedValue(1);
      storage.getPendingResponsesStrict.mockResolvedValue([
        {
          id: 1,
          surveyId,
          responseUpdate: { finished: true, data: { how: "great" }, ttc: {}, variables: {} },
          surveyStateSnapshot: pendingSnapshot,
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

    test("keeps the fallback when the reconnect sync only updated an older response", async () => {
      const survey = oneQuestion(endScreenEnding);
      // IndexedDB holds a finished response from an earlier display, and nothing of this one.
      resumeOnEnding(survey.id, "response-older");
      renderSurvey(survey, live({ offlineSupport: true, getSetIsResponseSendingFinished: undefined }));

      await waitFor(() =>
        expect(api.updateResponse).toHaveBeenCalledWith(
          expect.objectContaining({ responseId: "response-older", finished: true })
        )
      );
      await waitFor(() => expect(storage.clearSurveyProgress).toHaveBeenCalled());
      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      expect(screen.queryByText("Your ID: response-saved")).toBeNull();
    });

    test("keeps the fallback when an older response syncs but this one's update is rejected", async () => {
      const survey = oneQuestion(endScreenEnding);
      resumeOnEnding(survey.id);
      const [current] = await storage.getPendingResponsesStrict(survey.id);
      const older = serializeSurveyState(new SurveyState(survey.id, { responseId: "response-older" }));
      // The older display's response syncs first; this display's update is refused for good (409).
      storage.getPendingResponsesStrict.mockResolvedValue([
        { ...current, id: 2, surveyStateSnapshot: older },
        current,
      ]);
      storage.countPendingResponsesStrict.mockResolvedValue(2);
      api.updateResponse.mockImplementation(({ responseId }) =>
        Promise.resolve(
          responseId === "response-older"
            ? { ok: true, data: { quotaFull: false } }
            : { ok: false, error: { code: "bad_request", status: 409, message: "stale" } }
        )
      );
      renderSurvey(survey, live({ offlineSupport: true, getSetIsResponseSendingFinished: undefined }));

      await waitFor(() =>
        expect(api.updateResponse).toHaveBeenCalledWith(
          expect.objectContaining({ responseId: "response-saved" })
        )
      );
      await waitFor(() => expect(storage.clearSurveyProgress).toHaveBeenCalled());
      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      expect(screen.queryByText("Your ID: response-saved")).toBeNull();
    });

    test("keeps the fallback while the server has not taken the update", async () => {
      api.updateResponse.mockResolvedValue({
        ok: false,
        error: { code: "internal_server_error", status: 500, message: "down" },
      });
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

  describe("a response the server created on an earlier page", () => {
    // The ID is only safe to hand out once the response is finished: until the server has taken the
    // finishing write, the ID could still be used to overwrite the answers.

    test("keeps the fallback while the final save waits offline", async () => {
      const props = live({
        offlineSupport: true,
        onResponseCreated: vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>(),
      });
      renderSurvey(twoQuestions(endScreenEnding), props);
      await answerFirstPage(props);

      goOffline();
      await answerLastPageAndFinish();

      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      expect(screen.queryByText("Your ID: response-created")).toBeNull();
      expect(api.updateResponse).not.toHaveBeenCalled();
    });

    test("redirects with the fallback while the final save waits offline", async () => {
      const props = live({
        offlineSupport: true,
        onResponseCreated: vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>(),
      });
      renderSurvey(twoQuestions(redirectEnding), props);
      await answerFirstPage(props);

      goOffline();
      await answerLastPageAndFinish();

      await waitFor(() =>
        expect(props.onOpenExternalURL).toHaveBeenCalledWith("https://example.com/thanks?rid=none")
      );
      expect(props.onOpenExternalURL).toHaveBeenCalledTimes(1);
    });

    test("on a host without the acknowledgment gate, shows the ID only once the final save is taken", async () => {
      const update = deferred<Awaited<ReturnType<typeof api.updateResponse>>>();
      api.updateResponse.mockReturnValueOnce(update.promise);
      const props = live({
        getSetIsResponseSendingFinished: undefined,
        onResponseCreated: vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>(),
      });
      renderSurvey(twoQuestions(endScreenEnding), props);
      await answerFirstPage(props);

      await answerLastPageAndFinish();

      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      await waitFor(() =>
        expect(api.updateResponse).toHaveBeenCalledWith(
          expect.objectContaining({ responseId: "response-created", finished: true })
        )
      );
      expect(screen.queryByText("Your ID: response-created")).toBeNull();

      update.resolve({ ok: true, data: { quotaFull: false } });

      expect(await screen.findByText("Your ID: response-created")).toBeTruthy();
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

  describe("with Finish later (ADR 0119)", () => {
    const earlier = { id: "response-earlier", data: { how: "great" }, ttc: { how: 5 }, language: null };
    const canRestart = (
      onRestart: SurveyContainerProps["onRestart"],
      overrides: Partial<SurveyContainerProps> = {}
    ) =>
      live({
        getSetIsResponseSendingFinished: undefined,
        continuedResponse: earlier,
        isProgressSaved: true,
        onRestart,
        ...overrides,
      });

    const restartSurvey = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "common.restart_survey" }));
      fireEvent.click(screen.getByRole("button", { name: "common.confirm_restart" }));
      await waitFor(() => navButton("common.next"));
    };

    /** Finishes the survey while the final save is on its way; returns what lets it arrive. */
    const finishWithSlowSave = async () => {
      const update = deferred<Awaited<ReturnType<typeof api.updateResponse>>>();
      api.updateResponse.mockReturnValueOnce(update.promise);
      await answerLastPageAndFinish();
      expect(await screen.findByText("Your ID: none")).toBeTruthy();
      return () => update.resolve({ ok: true, data: { quotaFull: false } });
    };

    test("a continued response shows its own ID once it is finished", async () => {
      renderSurvey(twoQuestions(endScreenEnding), canRestart(undefined));

      const acknowledge = await finishWithSlowSave();
      acknowledge();

      expect(await screen.findByText("Your ID: response-earlier")).toBeTruthy();
      expect(api.createResponse).not.toHaveBeenCalled();
    });

    // The web shell's Restart hands back the page's hidden fields, a survey link's nothing.
    test.each([
      ["survey link", "link", {}],
      ["website survey", "app", { hiddenFieldsRecord: {} }],
    ])("after Restart, a %s shows the new response's ID and never the old one", async (_, type, result) => {
      const onResponseCreated = vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>();
      const survey = { ...twoQuestions(endScreenEnding), type: type as "link" | "app" };
      const props = canRestart(() => Promise.resolve(result), {
        onResponseCreated,
        onResponseSaved: () => Promise.resolve(true),
      });
      renderSurvey(survey, props);
      await restartSurvey();
      await answerFirstPage(props);

      const acknowledge = await finishWithSlowSave();
      acknowledge();

      expect(await screen.findByText("Your ID: response-created")).toBeTruthy();
      expect(screen.queryByText("Your ID: response-earlier")).toBeNull();
    });

    test("after Restart, an invite keeps the ID of its one response", async () => {
      const emptied = { ...earlier, data: {}, ttc: {} };
      renderSurvey(
        twoQuestions(endScreenEnding),
        canRestart(() => Promise.resolve({ continuedResponse: emptied }), { inviteToken: "invite-token" })
      );
      await restartSurvey();
      fireEvent.input(await field(QUESTION), { target: { value: "again" } });
      fireEvent.click(navButton("common.next"));
      await waitFor(() => expect(api.updateResponse).toHaveBeenCalledTimes(1));

      const acknowledge = await finishWithSlowSave();
      acknowledge();

      expect(await screen.findByText("Your ID: response-earlier")).toBeTruthy();
      expect(api.createResponse).not.toHaveBeenCalled();
    });
  });
});
