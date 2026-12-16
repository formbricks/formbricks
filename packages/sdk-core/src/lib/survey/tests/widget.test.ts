import { afterEach, describe, expect, test, vi } from "vitest";
import type { TStartMessage } from "@/bridge/types";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSettings,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness, createSetUpHarness, isUserRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/*
 * Moved from packages/js-core/src/lib/survey/tests/widget.test.ts and survey-concurrency.test.ts, and
 * driven through the bridge: `survey.show` stands in for `renderSurvey`, and the shell's `survey.*`
 * messages for the renderer's callbacks. Assertions that changed for the bridge name ENG-7623.
 *
 * Not moved: the renderer script loading, prefetch, nonce, live region and widget container (the web
 * shell, ENG-7732), show conditions, a creative's click and SPA navigation (web build, ENG-7734), and the
 * renderer's own language resolver (SDK Core imports the shared matcher itself, ENG-7620 #16).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const setUp = (surveys: TWorkspaceStateSurvey[], options: { start?: Partial<TStartMessage> } = {}) =>
  createSetUpHarness({ workspace: makeWorkspaceState({ surveys }), ...options });

/** A segment with no filters: anonymous visitors see its surveys too. */
const SEGMENT = { id: "segment-1", hasFilters: false };

const track = (harness: THarness, properties?: unknown) =>
  harness.run("track", { code: "checkout", ...(properties ? { properties } : {}) });

describe("whether a triggered survey shows", () => {
  test("a display percentage samples visitors", async () => {
    const harness = await setUp([makeSurvey({ displayPercentage: 50 })]);
    const random = vi.spyOn(Math, "random");

    random.mockReturnValue(0.9);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("debug")).toContain(
      'Survey display of "survey-1" skipped based on displayPercentage.'
    );

    random.mockReturnValue(0.1);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a delayed survey shows once its delay has passed", async () => {
    const harness = await setUp([makeSurvey({ delay: 5 })]);

    harness.command("track", { code: "checkout" });
    await harness.advance(4_999);
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("debug")).toContain('Delaying survey "survey-1" by 5 seconds.');

    await harness.advance(1);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("while a survey is open, another trigger is skipped and logged", async () => {
    const harness = await setUp([makeSurvey()]);
    await track(harness);

    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.logs("debug")).toContain("A survey is already running. Skipping.");
  });

  test("a survey waiting out its delay also holds the guard", async () => {
    const harness = await setUp([makeSurvey({ delay: 10 })]);

    harness.command("track", { code: "checkout" });
    await harness.advance(100);
    harness.command("track", { code: "checkout" });
    await harness.advance(10_000);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("the props SDK Core hands the renderer", () => {
  test("workspace and survey custom CSS go out as one prop", async () => {
    const workspaceCss = { light: "@layer fb-workspace { #fbjs { color: red !important } }" };
    const surveyCss = { dark: '@layer fb-survey-dark { #fbjs[data-appearance="dark"] { color: blue } }' };
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ customCss: surveyCss })],
        settings: makeSettings({ customCss: workspaceCss }),
      }),
    });

    await track(harness);

    expect(harness.messages("survey.show")[0].props.customCss).toEqual({
      workspace: workspaceCss,
      survey: surveyCss,
    });
  });

  test("a state saved before the server sent custom CSS sends neither scope", async () => {
    const harness = await setUp([makeSurvey()]);

    await track(harness);

    // The old JS Core passed `{ workspace: undefined, survey: undefined }`; JSON drops both keys (ENG-7623 #8).
    expect(harness.messages("survey.show")[0].props.customCss).toEqual({});
  });

  test("the survey's overrides win over the workspace's placement, overlay and click-outside", async () => {
    const harness = await setUp([
      makeSurvey({ workspaceOverwrites: { placement: "center", overlay: "dark", clickOutsideClose: false } }),
    ]);

    await track(harness);

    expect(harness.messages("survey.show")[0].props).toMatchObject({
      placement: "center",
      overlay: "dark",
      clickOutside: false,
    });
  });

  test("the contact comes from the identified user", async () => {
    // An identified user sees only surveys whose segment the server put them in.
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ segment: SEGMENT })] }),
      user: makeUserState(
        { userId: "user-abc", contactId: "contact-abc", segments: [SEGMENT.id] },
        inMinutes(30)
      ),
    });

    await harness.run("setUserId", { userId: "user-abc" });
    await track(harness);

    expect(harness.messages("survey.show")[0].props.contactId).toBe("contact-abc");
  });

  test("passes the track call's hidden fields on verbatim, filtering nothing itself", async () => {
    // ENG-2472: SDK Core is a dumb pipe; the renderer and the server own the ingest contract.
    const hiddenFields = { plan: "pro", __proto__x: "kept", list: ["a", "b"], count: 3 };
    const harness = await setUp([makeSurvey()]);

    await track(harness, { hiddenFields });

    expect(harness.messages("survey.show")[0].props.hiddenFieldsRecord).toEqual(hiddenFields);
  });

  test("merges the Embedded Data bag under the track call's hidden fields, as it is when the survey shows", async () => {
    const harness = await setUp([makeSurvey({ delay: 2 })]);
    await harness.run("setEmbeddedData", { data: { pageType: "product", plan: "from-bag" } });

    harness.command("track", { code: "checkout", properties: { hiddenFields: { plan: "from-track" } } });
    await harness.advance(100);
    // Written while the survey waits out its delay: the record is taken when it shows.
    await harness.run("setEmbeddedData", { data: { pageType: "checkout" } });
    await harness.advance(2_000);

    expect(harness.messages("survey.show")[0].props.hiddenFieldsRecord).toEqual({
      pageType: "checkout",
      plan: "from-track",
    });
  });
});

describe("the survey's language", () => {
  const germanEnglishSurvey = (autoSelectLanguage: boolean, extra: Partial<TWorkspaceStateSurvey> = {}) =>
    makeSurvey({
      autoSelectLanguage,
      languages: [
        { language: { code: "en-US" }, default: true, enabled: true },
        { language: { code: "de-DE" }, default: false, enabled: true },
      ],
      ...extra,
    });

  const showWith = async ({
    survey,
    language,
    preferredLanguages = ["de-DE", "en"],
  }: {
    survey: TWorkspaceStateSurvey;
    language?: string;
    preferredLanguages?: string[];
  }): Promise<THarness> => {
    const harness = await setUp([survey], { start: { preferredLanguages } });
    // Without a user the language stays on the device.
    if (language) await harness.run("setLanguage", { language });
    await track(harness);
    return harness;
  };

  const languageCodes = (harness: THarness) =>
    harness.messages("survey.show").map((show) => show.props.languageCode);

  test("one language needs no matching", async () => {
    const harness = await showWith({ survey: makeSurvey(), language: "fr" });
    expect(languageCodes(harness)).toEqual(["default"]);
  });

  test("the default language when none is set and the survey doesn't use browser language", async () => {
    const harness = await showWith({ survey: germanEnglishSurvey(false) });
    expect(languageCodes(harness)).toEqual(["default"]);
  });

  test("the shell's preferred languages when the survey uses browser language", async () => {
    const harness = await showWith({ survey: germanEnglishSurvey(true) });
    expect(languageCodes(harness)).toEqual(["de-DE"]);
  });

  // ENG-7620 #16: SDK Core runs the shared matcher, as the old JS Core did through the renderer bundle,
  // so "de" finds "de-DE". The exact-only fallback this test was moved with is gone.
  test("a preferred language matches the survey's regional code with the shared matcher", async () => {
    const harness = await showWith({
      survey: germanEnglishSurvey(true),
      preferredLanguages: ["fr-FR", "de"],
    });
    expect(languageCodes(harness)).toEqual(["de-DE"]);
  });

  test("the default language when no preferred language matches", async () => {
    const harness = await showWith({
      survey: germanEnglishSurvey(true),
      preferredLanguages: ["fr-FR", "it"],
    });
    expect(languageCodes(harness)).toEqual(["default"]);
  });

  test("an explicit language matches by exact code, ignoring case", async () => {
    const harness = await showWith({ survey: germanEnglishSurvey(true), language: "DE-de" });
    expect(languageCodes(harness)).toEqual(["de-DE"]);
  });

  test("a disabled language's alias doesn't shadow an enabled code", async () => {
    const survey = germanEnglishSurvey(true, {
      languages: [
        { language: { code: "en-US" }, default: true, enabled: true },
        { language: { code: "de-AT", alias: "de" }, default: false, enabled: false },
        { language: { code: "de" }, default: false, enabled: true },
      ],
    });
    const harness = await showWith({ survey, language: "de" });
    expect(languageCodes(harness)).toEqual(["de"]);
  });

  test("an explicit language the survey doesn't offer skips it cleanly, and the next survey isn't blocked", async () => {
    const harness = await setUp([germanEnglishSurvey(true), makeSurvey({ id: "single-language" })]);
    await harness.run("setLanguage", { language: "fr" });

    await track(harness);

    expect(harness.logs("debug")).toContain('Survey "survey-1" is not available in specified language.');
    expect(harness.events("formbricks_survey_shown")).toEqual([{ surveyId: "single-language" }]);
    expect(harness.shownSurveyIds()).toEqual(["single-language"]);
  });
});

describe("lifecycle events for the host app", () => {
  test("survey_shown goes out when the survey is handed to the shell, not when the display is saved", async () => {
    const harness = await setUp([makeSurvey()]);

    await track(harness);

    expect(harness.events("formbricks_survey_shown")).toEqual([{ surveyId: "survey-1" }]);
    const shownAt = harness.sent.findIndex(
      (message) => message.type === "event" && message.name === "formbricks_survey_shown"
    );
    const showAt = harness.sent.findIndex((message) => message.type === "survey.show");
    expect(shownAt).toBeLessThan(showAt);
  });

  test("a close after logout already took the survey down is reported once", async () => {
    const harness = await setUp([makeSurvey()]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    await harness.run("logout");
    harness.receive({ type: "survey.closed", id });
    await harness.settle();

    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);
  });

  test("logout with no survey on screen reports no close", async () => {
    const harness = await setUp([makeSurvey()]);

    await harness.run("logout");

    expect(harness.events("formbricks_survey_closed")).toEqual([]);
  });

  // ENG-7623 #8: exactly one closed/failed ends a show, but `finished` is a callback, not an end. The
  // renderer reports a finished response once it has been sent, which can be after the ending card closed.
  test("a survey.finished that arrives after survey.closed still reports the finished response, once", async () => {
    const harness = await setUp([makeSurvey()]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);
  });

  test("a survey.finished before the close is reported once, not again after it", async () => {
    const harness = await setUp([makeSurvey()]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
  });

  test("a show that failed never finishes", async () => {
    const harness = await setUp([makeSurvey()]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.failed", id, reason: "load error" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("the mobile build adds none of the web renderer's props", async () => {
    const harness = await setUp([makeSurvey()]);

    await track(harness);

    const [show] = harness.messages("survey.show");
    for (const webOnly of ["action", "creativeId", "visit", "pageFont", "recaptchaSiteKey"]) {
      expect(show.props).not.toHaveProperty(webOnly);
    }
  });
});

// ENG-8211: the renderer reports what the server saved once the save returns, which can be after the
// respondent closed the survey. The server has it, so SDK Core counts it too.
describe("a callback that arrives after survey.closed", () => {
  // "Show until responded": the survey shows on every trigger until the visitor has responded.
  const setUpUntilResponded = () => setUp([makeSurvey({ displayOption: "displayMultiple" })]);
  const savedUserData = (harness: THarness) =>
    (harness.lastSaved() as { user: { data: { responses: string[]; displays: { surveyId: string }[] } } })
      .user.data;

  const showThenClose = async (harness: THarness): Promise<string> => {
    await track(harness);
    const id = harness.showIdOf("survey-1");
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    return id;
  };

  test("a late survey.responseCreated counts the survey as answered, so it doesn't show again", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
    ]);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  // Android forwards only a late `finished` once the show ended, never a late `responseCreated`.
  test("a late survey.finished alone counts the survey as answered", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a late survey.responseCreated and survey.finished record the response once", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
  });

  test("a late survey.displayCreated counts the display", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    harness.receive({ type: "survey.displayCreated", id });
    await harness.settle();

    expect(savedUserData(harness).displays.map(({ surveyId }) => surveyId)).toEqual(["survey-1"]);
  });

  // The renderer doesn't wait for the display before it sends the response, so a slow display can
  // return after the respondent finished and the ending card closed the survey.
  test("a survey.displayCreated after survey.finished and survey.closed still counts the display", async () => {
    const harness = await setUp([makeSurvey({ displayOption: "displayOnce" })]);
    await track(harness);
    const id = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    harness.receive({ type: "survey.displayCreated", id });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();
    await track(harness);

    expect(savedUserData(harness).displays.map(({ surveyId }) => surveyId)).toEqual(["survey-1"]);
    expect(harness.events("formbricks_response_submitted")).toHaveLength(1);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a late callback for the last show leaves the next show alone", async () => {
    const harness = await setUpUntilResponded();
    const firstId = await showThenClose(harness);
    await track(harness);
    const secondId = harness.showIdOf("survey-1");

    harness.receive({ type: "survey.responseCreated", id: firstId, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id: firstId, responseId: "response-1" });
    await harness.settle();

    // The second show is still open: it holds the guard and hasn't closed.
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);

    harness.receive({ type: "survey.finished", id: secondId, responseId: "response-2" });
    harness.receive({ type: "survey.closed", id: secondId });
    await harness.settle();

    expect(harness.events("formbricks_response_submitted")).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
      { surveyId: "survey-1", responseId: "response-2", finished: true },
    ]);
    expect(harness.events("formbricks_survey_closed")).toEqual([
      { surveyId: "survey-1" },
      { surveyId: "survey-1" },
    ]);
  });

  test("after a logout, a late callback writes nothing into the next user's state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    await harness.run("logout");
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("after a forced setup for another workspace, a late callback writes nothing into its state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL, force: true });
    harness.receive({ type: "survey.displayCreated", id });
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(savedUserData(harness).displays).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("after a forced refresh fails, a late callback writes nothing into the next workspace's state", async () => {
    const harness = await setUpUntilResponded();
    const id = await showThenClose(harness);

    let offline = true;
    harness.route(
      () => offline,
      () => "network"
    );
    expect(
      await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL, force: true }, 60_000)
    ).toMatchObject({ error: { code: "network_error" } });
    offline = false;

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL });
    harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    await harness.settle();

    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });

  test("a survey still open when a forced refresh fails closes before the next workspace sets up", async () => {
    const harness = await setUpUntilResponded();
    await track(harness);
    const id = harness.showIdOf("survey-1");

    let offline = true;
    harness.route(
      () => offline,
      () => "network"
    );
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL, force: true }, 60_000);
    offline = false;

    await harness.run("setup", { workspaceId: "workspace-2", appUrl: APP_URL });
    harness.receive({ type: "survey.finished", id, responseId: "response-1" });
    await harness.settle();

    expect(harness.messages("survey.close").map((message) => message.id)).toEqual([id]);
    expect(savedUserData(harness).responses).toEqual([]);
    expect(harness.events("formbricks_response_submitted")).toEqual([]);
  });
});

describe("the segment refresh after an interaction", () => {
  const INTERACTIONS = [
    ["survey.displayCreated", "onDisplay"],
    ["survey.responseCreated", "onResponse"],
    ["survey.finished", "onFinished"],
  ] as const;

  const showTo = async ({
    userId,
    interactionRefresh,
  }: {
    userId: string | null;
    interactionRefresh?: { onDisplay: boolean; onResponse: boolean; onFinished: boolean };
  }) => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ segment: SEGMENT, ...(interactionRefresh && { interactionRefresh }) })],
      }),
      user: makeUserState({ userId, segments: [SEGMENT.id] }, inMinutes(30)),
    });
    harness.start();
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    if (userId) await harness.run("setUserId", { userId });
    await track(harness);
    return harness;
  };

  /** Sends one interaction and counts the `/user` calls it caused once the queue's debounce has run. */
  const userCallsAfter = async (harness: THarness, type: string): Promise<number> => {
    const before = harness.requests(isUserRequest).length;
    harness.receive({ type, id: harness.showIdOf("survey-1"), responseId: "response-1" });
    await harness.advance(1_000);
    return harness.requests(isUserRequest).length - before;
  };

  test("refreshes on each interaction the survey's interactionRefresh enables", async () => {
    const harness = await showTo({
      userId: "user-abc",
      interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
    });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(1);
    expect(JSON.parse(harness.requests(isUserRequest).at(-1)?.body ?? "")).toMatchObject({
      userId: "user-abc",
    });
  });

  test("never refreshes for a survey without interactionRefresh", async () => {
    const harness = await showTo({ userId: "user-abc" });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(0);
  });

  test("never refreshes for an anonymous user", async () => {
    const harness = await showTo({
      userId: null,
      interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
    });

    for (const [type] of INTERACTIONS) expect(await userCallsAfter(harness, type), type).toBe(0);
  });

  test("gates each interaction on its own (seen-only refreshes on display only)", async () => {
    const harness = await showTo({
      userId: "user-abc",
      interactionRefresh: { onDisplay: true, onResponse: false, onFinished: false },
    });

    expect(await userCallsAfter(harness, "survey.displayCreated")).toBe(1);
    expect(await userCallsAfter(harness, "survey.responseCreated")).toBe(0);
    expect(await userCallsAfter(harness, "survey.finished")).toBe(0);
  });
});
