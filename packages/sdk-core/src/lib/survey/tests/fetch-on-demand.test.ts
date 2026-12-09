import { afterEach, describe, expect, test, vi } from "vitest";
import type { TStartMessage } from "@/bridge/types";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeActionClass,
  makeSavedData,
  makeSettings,
  makeSurvey,
  makeTargetingList,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import {
  type THarness,
  type THttpReply,
  createHarness,
  isEnvironmentRequest,
  isSurveyRequest,
  isTargetingRequest,
} from "@/tests/harness";
import type { TWorkspaceStateSettings, TWorkspaceStateSurvey } from "@/types/config";

/*
 * ENG-7905, ADR 0072: SDK Core decides from the Targeting list and fetches a survey in full only when it
 * shows. The fake server here is 6.3+ unless a test leaves the Targeting list unserved (404).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

/** A survey with content only the survey endpoint carries. */
const fullSurvey = (overrides: Partial<TWorkspaceStateSurvey> = {}): TWorkspaceStateSurvey =>
  makeSurvey({
    welcomeCard: { enabled: true, headline: { default: "Hi" } },
    questions: [{ id: "q1", type: "openText", headline: { default: "Why?" } }],
    endings: [{ id: "end", type: "endScreen" }],
    styling: { overwriteThemeStyling: true, brandColor: { light: "#123456" } },
    customCss: { light: "@layer fb-survey { #fbjs { color: red } }" },
    ...overrides,
  });

const setUp = async (
  surveys: TWorkspaceStateSurvey[],
  { start = {}, settings }: { start?: Partial<TStartMessage>; settings?: TWorkspaceStateSettings } = {}
): Promise<THarness> => {
  const harness = await createHarness();
  harness.serveTargeting({ surveys, ...(settings && { settings }) });
  harness.start(start);
  expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
  return harness;
};

const track = (harness: THarness) => harness.run("track", { code: "checkout" });

const shownSurvey = (harness: THarness): Record<string, unknown> =>
  harness.messages("survey.show").at(-1)?.props.survey as Record<string, unknown>;

describe("which list SDK Core reads", () => {
  test("asks for the Targeting list, with the platform and its version, and not the environment", async () => {
    const harness = await setUp([fullSurvey()]);

    expect(harness.requests(isTargetingRequest).map(({ url }) => url)).toEqual([
      `${APP_URL}/api/v2/client/${WORKSPACE_ID}/targeting?sdk=ios&core=0.0.1`,
    ]);
    expect(harness.requests(isEnvironmentRequest)).toEqual([]);
  });

  test("on a 404 falls back to the environment state and shows its surveys without fetching them", async () => {
    const survey = fullSurvey();
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [survey], expiresAt: inMinutes(0.5) }) });
    harness.start();
    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    await track(harness);

    expect(harness.requests(isTargetingRequest)).toHaveLength(1);
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    expect(harness.requests(isSurveyRequest())).toEqual([]);
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("remembers the fallback until the next start", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ expiresAt: inMinutes(0.5) }) });
    harness.start();
    await harness.run("setup", SETUP);

    // The 60 s check refreshes the expired state from the environment, without asking for the list again.
    await harness.advance(60_000);
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(2);
    expect(harness.requests(isTargetingRequest)).toHaveLength(1);

    // The next start (the server upgraded meanwhile) asks for the Targeting list again.
    const next = await createHarness();
    next.serveTargeting({ surveys: [fullSurvey()] });
    next.start({ saved: harness.messages("storage.save").at(-1)?.value ?? null });
    await next.advance(31 * 60_000);
    await next.run("setup", SETUP);
    expect(next.requests(isTargetingRequest)).toHaveLength(1);
    expect(next.requests(isEnvironmentRequest)).toEqual([]);
  });

  test("any other failure of the Targeting list fails like the environment request did, with no fallback", async () => {
    const harness = await createHarness();
    harness.route(isTargetingRequest, () => ({ status: 403, body: JSON.stringify({ code: "forbidden" }) }));
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "forbidden" } });
    expect(harness.requests(isEnvironmentRequest)).toEqual([]);
  });
});

describe("a saved list at the next start", () => {
  const startWithSaved = async (
    workspace: ReturnType<typeof makeWorkspaceState>,
    survey: TWorkspaceStateSurvey
  ) => {
    const harness = await createHarness();
    harness.serveTargeting({ surveys: [survey] });
    harness.start({ saved: makeSavedData({ workspace }) });
    await harness.run("setup", SETUP);
    return harness;
  };

  test("a saved Targeting list still fetches each survey when it shows", async () => {
    const survey = fullSurvey();
    const harness = await startWithSaved(
      { ...makeTargetingList({ surveys: [survey] }), isTargetingList: true },
      survey
    );

    await track(harness);

    expect(harness.requests(isTargetingRequest)).toEqual([]);
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("a saved Targeting list replaced by the environment state after a downgrade stops fetching", async () => {
    const survey = fullSurvey();
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [survey] }) });
    harness.start({
      saved: makeSavedData({
        workspace: {
          ...makeTargetingList({ surveys: [survey], expiresAt: inMinutes(-1) }),
          isTargetingList: true,
        },
      }),
    });
    await harness.run("setup", SETUP);

    await track(harness);

    expect(harness.lastSaved()).not.toHaveProperty("workspace.isTargetingList");
    expect(harness.requests(isSurveyRequest())).toEqual([]);
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("a saved environment state shows its own surveys", async () => {
    const survey = fullSurvey();
    const harness = await startWithSaved(makeWorkspaceState({ surveys: [survey] }), survey);

    await track(harness);

    expect(harness.requests(isSurveyRequest())).toEqual([]);
    expect(shownSurvey(harness)).toEqual(survey);
  });
});

describe("showing a survey from the Targeting list", () => {
  test("fetches the survey when it shows and hands the shell the fetched survey", async () => {
    const survey = fullSurvey();
    const harness = await setUp([survey], {
      settings: makeSettings({ styling: { allowStyleOverwrite: true } }),
    });

    await track(harness);

    expect(harness.requests(isSurveyRequest()).map(({ url }) => url)).toEqual([
      `${APP_URL}/api/v2/client/${WORKSPACE_ID}/surveys/survey-1`,
    ]);
    expect(shownSurvey(harness)).toEqual(survey);
    const { props } = harness.messages("survey.show")[0];
    expect(props.styling).toEqual(survey.styling);
    expect(props.customCss).toEqual({ survey: survey.customCss });
  });
});

describe("the fetch runs during the survey's delay", () => {
  test("starts when the survey passes and the survey shows when the delay ends", async () => {
    const harness = await setUp([fullSurvey({ delay: 5 })]);

    harness.command("track", { code: "checkout" });
    await harness.advance(10);
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    expect(harness.shownSurveyIds()).toEqual([]);

    await harness.advance(4_990);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a fetch slower than the delay shows the survey when it returns", async () => {
    const survey = fullSurvey({ delay: 1 });
    const harness = await setUp([survey]);
    harness.route(isSurveyRequest(), () => "hang");

    harness.command("track", { code: "checkout" });
    await harness.advance(5_000);
    expect(harness.shownSurveyIds()).toEqual([]);

    harness.respond(harness.requests(isSurveyRequest())[0].id, {
      status: 200,
      body: JSON.stringify({ data: survey }),
    });
    await harness.settle();
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("a survey called off while its fetch is out never shows", async () => {
    const harness = await setUp([fullSurvey({ delay: 1 })]);
    harness.route(isSurveyRequest(), () => "hang");
    harness.command("track", { code: "checkout" });
    await harness.advance(2_000);

    await harness.run("logout");
    harness.respond(harness.requests(isSurveyRequest())[0].id, {
      status: 200,
      body: JSON.stringify({ data: fullSurvey() }),
    });
    await harness.settle();

    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("a fetch that fails after its survey was called off leaves the next survey's slot alone", async () => {
    const first = fullSurvey({ id: "first", delay: 1 });
    const second = fullSurvey({ id: "second", triggers: [{ actionClass: makeActionClass("signup") }] });
    const harness = await setUp([first, second]);
    harness.route(isSurveyRequest("first"), () => "hang");
    harness.command("track", { code: "checkout" });
    await harness.advance(10);
    await harness.run("logout");
    await harness.run("track", { code: "signup" });
    expect(harness.shownSurveyIds()).toEqual(["second"]);

    harness.respond(harness.requests(isSurveyRequest("first"))[0].id, "network");
    await harness.settle();
    await harness.run("track", { code: "signup" });

    // Still held by the open survey: the late failure didn't free it.
    expect(harness.logs("debug")).toContain("A survey is already running. Skipping.");
    expect(harness.shownSurveyIds()).toEqual(["second"]);
  });
});

describe("a failed fetch skips the survey", () => {
  test.each([
    ["a 404", (): THttpReply => ({ status: 404, body: JSON.stringify({ code: "not_found" }) }), 0],
    ["a network error", (): THttpReply => "network", 0],
    ["the 10 s timeout", (): THttpReply => "hang", 10_000],
    ["a broken answer", (): THttpReply => ({ status: 200, body: "<html>" }), 0],
  ])("%s: nothing opens, no display, the slot is free, no retry", async (_name, reply, waitMs) => {
    const harness = await setUp([fullSurvey({ delay: 2 })]);
    harness.route(isSurveyRequest(), reply);

    harness.command("track", { code: "checkout" });
    await harness.advance(waitMs + 2_000);
    await harness.advance(60_000);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.requests(isSurveyRequest())).toHaveLength(1);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { displays: [], lastDisplayAt: null } } });

    // The next trigger is free to try again, and this time the survey loads.
    harness.serveTargeting({ surveys: [fullSurvey({ delay: 2 })] });
    harness.command("track", { code: "checkout" });
    await harness.advance(2_000);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.requests(isSurveyRequest())).toHaveLength(2);
  });

  test.each([
    ["a 404", (): THttpReply => ({ status: 404, body: "{}" }), 0, 404],
    ["the 10 s timeout", (): THttpReply => "hang", 10_000, "timeout"],
    ["a network error", (): THttpReply => "network", 0, "network"],
  ])("in debug mode, %s says fetchFailed with what happened", async (_name, reply, waitMs, fetchError) => {
    const harness = await setUp([fullSurvey()], { start: { debug: true } });
    harness.route(isSurveyRequest(), reply);

    harness.command("track", { code: "checkout" });
    await harness.advance(waitMs + 100);

    expect(harness.events("formbricks_debug")).toContainEqual(
      expect.objectContaining({ surveyId: "survey-1", outcome: "fetchFailed", fetchError })
    );
  });

  test("outside debug mode there is no debug event", async () => {
    const harness = await setUp([fullSurvey()]);
    harness.route(isSurveyRequest(), () => "network");

    await track(harness);

    expect(harness.events("formbricks_debug")).toEqual([]);
  });
});

describe("SDK Core keeps no copy of a fetched survey", () => {
  test("the saved data holds only the Targeting list, and the next show fetches again", async () => {
    const survey = fullSurvey();
    const harness = await setUp([survey]);

    await track(harness);
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    await harness.settle();
    await track(harness);

    expect(JSON.stringify(harness.lastSaved())).not.toContain("Why?");
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(2);
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });
});

describe("display options and recontact days, decided from the Targeting list", () => {
  /** Shows the survey once, the shell reports the display and closes it, then tracks again. */
  const showTwice = async (
    surveys: TWorkspaceStateSurvey[],
    { settings, respond = false }: { settings?: TWorkspaceStateSettings; respond?: boolean } = {}
  ): Promise<THarness> => {
    const harness = await setUp(surveys, settings ? { settings } : {});
    await track(harness);
    const id = harness.showIdOf("survey-1");
    harness.receive({ type: "survey.displayCreated", id });
    if (respond) harness.receive({ type: "survey.responseCreated", id, responseId: "response-1" });
    harness.receive({ type: "survey.closed", id });
    await harness.settle();
    await track(harness);
    return harness;
  };

  test.each([
    ["displayOnce shows once", { displayOption: "displayOnce" }, false, 1],
    ["displayMultiple shows again until a response", { displayOption: "displayMultiple" }, false, 2],
    ["displayMultiple stops after a response", { displayOption: "displayMultiple" }, true, 1],
    ["displaySome shows up to its limit", { displayOption: "displaySome", displayLimit: 2 }, false, 2],
    ["displaySome stops at its limit", { displayOption: "displaySome", displayLimit: 1 }, false, 1],
    ["respondMultiple shows again after a response", { displayOption: "respondMultiple" }, true, 2],
    ["the survey's recontact days hold it back", { recontactDays: 1 }, false, 1],
  ] as const)("%s", async (_name, overrides, respond, shows) => {
    const harness = await showTwice([fullSurvey(overrides)], { respond });

    expect(harness.shownSurveyIds()).toHaveLength(shows);
    // A survey the list rules out is never fetched.
    expect(harness.requests(isSurveyRequest())).toHaveLength(shows);
  });

  test("the workspace's recontact days hold every survey back", async () => {
    const harness = await showTwice([fullSurvey()], { settings: makeSettings({ recontactDays: 3 }) });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("the survey's recontact days of 0 win over the workspace's", async () => {
    const harness = await showTwice([fullSurvey({ recontactDays: 0 })], {
      settings: makeSettings({ recontactDays: 3 }),
    });

    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  test("a segment with filters is not shown to an anonymous user, and never fetched", async () => {
    const harness = await setUp([fullSurvey({ segment: { id: "segment-1", hasFilters: true } })]);

    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.requests(isSurveyRequest())).toEqual([]);
  });

  test("an identified user in the segment sees it", async () => {
    const harness = await createHarness();
    harness.serveTargeting({ surveys: [fullSurvey({ segment: { id: "segment-1", hasFilters: true } })] });
    harness.serve({ user: makeUserState({ userId: "user-1", segments: ["segment-1"] }, inMinutes(30)) });
    harness.start();
    await harness.run("setup", { ...SETUP, userId: "user-1" });

    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});
