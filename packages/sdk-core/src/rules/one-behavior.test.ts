import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSavedData,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import {
  type THarness,
  createHarness,
  createSetUpHarness,
  isEnvironmentRequest,
  isUserRequest,
} from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/*
 * ENG-7620: one behavior for all five SDKs. One test (at least) per rule, driven through the bridge.
 *
 * Numbering: the spec's section 2, items 1-16. Items 1-10 are the ENG-7620 comment's 1-10. After that
 * the comment lists shared bugs instead: #11 "A /user response replaces the local history", #12 "Failed
 * user updates are lost", #13 "Timer syncs skip the update queue", #14 "A survey in a missing language
 * never shows", #15 "A changed appUrl or workspaceId is ignored". #16 is ENG-7623 #10. The comment's own
 * #11 ("Surveys with no segment: no change") is tested at the end.
 *
 * Tested elsewhere, with the rule named in the test: #3 and #4 in `failures.test.ts`, #9 in
 * `lib/user/tests/user.test.ts`, #10 in `bridge/bridge.test.ts` ("commands"), and the shared bug "the
 * survey showing flag gets stuck" in `failures.test.ts` ("render failures").
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const SEGMENT = { id: "segment-1", hasFilters: true };
const OPEN_SEGMENT = { id: "open", hasFilters: false };

const userCalls = (harness: THarness) =>
  harness
    .requests(isUserRequest)
    .map((request) => JSON.parse(request.body ?? "{}") as { userId: string; attributes?: object });

/** Set up with `user-1` identified in segment-1; later `/user` calls answer with the same state. */
const setUpIdentified = async (surveys: TWorkspaceStateSurvey[]): Promise<THarness> =>
  createSetUpHarness({
    workspace: makeWorkspaceState({ surveys }),
    user: makeUserState({ userId: "user-1", segments: [SEGMENT.id] }, inMinutes(60)),
    setupArgs: { userId: "user-1" },
  });

describe("ENG-7620 #1: waiting for pending user updates before targeting", () => {
  test("targets with the segments the pending update brought, when it lands within 5 s", async () => {
    const harness = await setUpIdentified([makeSurvey({ segment: SEGMENT })]);
    harness.route(isUserRequest, () => "hang");

    harness.command("setAttributes", { attributes: { plan: "free" } });
    const trackId = harness.command("track", { code: "checkout" });
    await harness.advance(2_000);
    const [pending] = harness.requests(isUserRequest).slice(-1);
    harness.respond(pending.id, {
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: [] }, inMinutes(60))),
    });
    await harness.advance(100);

    expect(harness.resultOf(trackId)).toMatchObject({ ok: true });
    // The update took the user out of segment-1, so nothing shows.
    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("after 5 s, targets with the segments it has; no second check before showing", async () => {
    const harness = await setUpIdentified([makeSurvey({ segment: SEGMENT })]);
    harness.route(isUserRequest, () => "hang");

    harness.command("setAttributes", { attributes: { plan: "free" } });
    harness.command("track", { code: "checkout" });
    await harness.advance(4_900);
    expect(harness.shownSurveyIds()).toEqual([]);
    await harness.advance(200);

    // The old JS Core skipped a segment-filtered survey when the update hadn't landed.
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("ENG-7620 #2: the display percentage", () => {
  const showsWith = async (displayPercentage: number | null, roll: number): Promise<boolean> => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ displayPercentage })] }),
    });
    vi.spyOn(Math, "random").mockReturnValue(roll);
    await harness.run("track", { code: "checkout" });
    return harness.shownSurveyIds().length > 0;
  };

  test("null means no check: no roll at all", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });
    const random = vi.spyOn(Math, "random");

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(random).not.toHaveBeenCalled();
  });

  test("a 0 never shows, even on the lowest roll (the old JS Core read 0 as no check)", async () => {
    expect(await showsWith(0, 0)).toBe(false);
  });

  test("shows when the roll from [0, 100) is below the percentage, not when it equals it", async () => {
    expect(await showsWith(50, 0.4999)).toBe(true);
    expect(await showsWith(50, 0.5)).toBe(false);
    expect(await showsWith(100, 0.9999)).toBe(true);
  });
});

describe("ENG-7620 #5: several surveys match", () => {
  test("in the server's order, the first that passes every check shows; a failed check tries the next", async () => {
    const languages = [
      { language: { code: "en" }, default: true, enabled: true },
      { language: { code: "de" }, default: false, enabled: true },
    ];
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "rolled-out", displayPercentage: 10 }),
          makeSurvey({ id: "wrong-language", languages }),
          makeSurvey({ id: "first-to-pass" }),
          makeSurvey({ id: "later" }),
        ],
      }),
    });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await harness.run("setLanguage", { language: "fr" });

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual(["first-to-pass"]);
  });
});

describe("ENG-7620 #6: one survey at a time", () => {
  test("while a survey is open, a new match is ignored and logged", async () => {
    const other = makeSurvey({
      id: "other",
      triggers: [
        { actionClass: { id: "a2", key: "signup", type: "code", name: "signup", noCodeConfig: null } },
      ],
    });
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey(), other] }),
    });
    await harness.run("track", { code: "checkout" });

    await harness.run("track", { code: "signup" });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.logs("debug")).toContain("A survey is already running. Skipping.");
  });

  test("while a survey waits out its delay, a new match is ignored too", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ delay: 10 })] }),
    });

    harness.command("track", { code: "checkout" });
    await harness.advance(1_000);
    await harness.run("track", { code: "checkout" });
    await harness.advance(10_000);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.logs("debug")).toContain("A survey is already running. Skipping.");
  });

  test.each([
    ["logout", "logout", undefined],
    ["a switch to another user", "setUserId", { userId: "user-2" }],
  ])("a survey still waiting out its delay is called off by %s", async (_, name, args) => {
    // A segment with no filters: user-1, the anonymous user after logout and user-2 all see it.
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ delay: 10, segment: OPEN_SEGMENT })] }),
      user: makeUserState({ userId: "user-1", segments: [OPEN_SEGMENT.id] }, inMinutes(60)),
      setupArgs: { userId: "user-1" },
    });

    harness.command("track", { code: "checkout" });
    await harness.advance(1_000);
    await harness.run(name, args);
    await harness.advance(10_000);
    expect(harness.shownSurveyIds()).toEqual([]);

    // Nothing is left holding the one-survey guard: the next match shows, once.
    harness.command("track", { code: "checkout" });
    await harness.advance(11_000);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("ENG-7620 #7: unknown values from the server", () => {
  test("an unknown value hides only that survey, and says why", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({
            id: "from-the-future",
            displayOption: "showForever" as TWorkspaceStateSurvey["displayOption"],
          }),
          makeSurvey({ id: "known" }),
        ],
      }),
    });

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual(["known"]);
    expect(harness.logs("warn")).toEqual([
      'Survey "from-the-future" is hidden: unknown displayOption "showForever" from the server',
    ]);
  });

  test("unknown fields are ignored and passed on with the survey", async () => {
    const survey = { ...makeSurvey(), futureField: { anything: true } };
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [survey] }) });

    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.survey).toMatchObject({
      futureField: { anything: true },
    });
  });

  test.each([
    ["not JSON", "<html>oops</html>"],
    ["no data", JSON.stringify({ ok: true })],
    ["data without its top-level fields", JSON.stringify({ data: { expiresAt: inMinutes(60) } })],
  ])("a broken environment response (%s) is a failed fetch", async (_case, body) => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({ status: 200, body }));
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "network_error" } });

    harness.route(isEnvironmentRequest, () => ({
      status: 200,
      body: environmentBody(makeWorkspaceState({ surveys: [makeSurvey()] })),
    }));
    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a broken /user response is a failed call: the user stays as it was", async () => {
    const harness = await setUpIdentified([makeSurvey({ segment: SEGMENT })]);
    harness.route(isUserRequest, () => ({
      status: 200,
      body: JSON.stringify({ data: { state: { data: {} } } }),
    }));

    await harness.run("setAttributes", { attributes: { plan: "free" } }, 60_000);

    expect(harness.lastSaved()).toMatchObject({
      user: { data: { userId: "user-1", segments: [SEGMENT.id] } },
    });
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("ENG-7620 #8: when the SDK counts as set up", () => {
  test("no saved state, a user id, and a failed /user: set up, with an anonymous user", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [makeSurvey({ segment: OPEN_SEGMENT })] }) });
    harness.route(isUserRequest, () => "network");
    harness.start();

    expect(await harness.run("setup", { ...SETUP, userId: "user-1" }, 60_000)).toMatchObject({ ok: true });

    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });
    expect(harness.events("formbricks_setup_successful")).toHaveLength(1);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("no saved state and a user id: set up once both the workspace and /user answered", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => "hang");
    harness.start();

    const setupId = harness.command("setup", { ...SETUP, userId: "user-1" });
    await harness.advance(1_000);
    expect(harness.resultOf(setupId)).toBeUndefined();

    harness.respond(harness.requests(isUserRequest)[0].id, {
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    });
    await harness.advance(1);
    expect(harness.resultOf(setupId)).toMatchObject({ ok: true });
  });

  test("a still-valid saved state: set up right away, with no request", async () => {
    const harness = await createHarness();
    harness.start({ saved: makeSavedData() });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests()).toEqual([]);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ ok: true });
  });

  test("an expired saved state: set up only once the refresh succeeds", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "hang");
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }) }) });

    const setupId = harness.command("setup", SETUP);
    await harness.advance(1_000);
    expect(harness.resultOf(setupId)).toBeUndefined();

    harness.respond(harness.requests(isEnvironmentRequest)[0].id, {
      status: 200,
      body: environmentBody(makeWorkspaceState()),
    });
    await harness.advance(1);
    expect(harness.resultOf(setupId)).toMatchObject({ ok: true });
  });
});

describe("ENG-7620 #11 (shared bug: a /user response replaces the local history): merge, don't replace", () => {
  test("displays and responses are combined, lastDisplayAt is the later one, the rest is the server's", async () => {
    const harness = await setUpIdentified([makeSurvey({ id: "seen-here", segment: SEGMENT })]);
    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("seen-here") });
    harness.receive({ type: "survey.responseCreated", id: harness.showIdOf("seen-here"), responseId: "r-1" });
    await harness.settle();
    const local = (harness.lastSaved() as { user: { data: { lastDisplayAt: string } } }).user.data;

    const serverDisplay = { surveyId: "seen-elsewhere", createdAt: inMinutes(-60 * 24) };
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(
        makeUserState(
          {
            userId: "user-1",
            contactId: "contact-9",
            segments: ["segment-2"],
            displays: [serverDisplay],
            responses: ["seen-elsewhere", "seen-here"],
            lastDisplayAt: serverDisplay.createdAt,
          },
          inMinutes(30)
        )
      ),
    }));
    await harness.run("setAttributes", { attributes: { plan: "pro" } });

    const { user } = harness.lastSaved() as {
      user: { data: { displays: { surveyId: string }[]; responses: string[]; lastDisplayAt: string } };
    };
    expect(user.data).toMatchObject({ contactId: "contact-9", segments: ["segment-2"] });
    expect(user.data.displays.map((display) => display.surveyId)).toEqual(["seen-elsewhere", "seen-here"]);
    expect(user.data.responses).toEqual(["seen-elsewhere", "seen-here"]);
    expect(user.data.lastDisplayAt).toBe(local.lastDisplayAt);
  });

  test("a display both sides know counts once, so a display limit isn't reached early", async () => {
    const limited = makeSurvey({
      id: "limited",
      segment: SEGMENT,
      displayOption: "displaySome",
      displayLimit: 2,
    });
    const harness = await setUpIdentified([limited]);
    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("limited") });
    harness.receive({ type: "survey.closed", id: harness.showIdOf("limited") });
    await harness.settle();

    // The server stored the same display, stamped with its own time.
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(
        makeUserState(
          {
            userId: "user-1",
            segments: [SEGMENT.id],
            displays: [{ surveyId: "limited", createdAt: inMinutes(-0.01) }],
            lastDisplayAt: inMinutes(-0.01),
          },
          inMinutes(30)
        )
      ),
    }));
    await harness.run("setAttributes", { attributes: { plan: "pro" } });

    const { user } = harness.lastSaved() as { user: { data: { displays: unknown[] } } };
    expect(user.data.displays).toHaveLength(1);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["limited", "limited"]);
  });
});

describe("ENG-7620 #12 (shared bug: failed user updates are lost): they stay queued", () => {
  const failingThenOk = (harness: THarness): { fail: (value: boolean) => void } => {
    let failing = true;
    harness.route(isUserRequest, () =>
      failing
        ? "network"
        : { status: 200, body: userBody(makeUserState({ userId: "user-1" }, inMinutes(60))) }
    );
    return {
      fail: (value) => {
        failing = value;
      },
    };
  };

  test("a newer value for the same field wins, and they go out with the next /user call", async () => {
    const harness = await setUpIdentified([]);
    const server = failingThenOk(harness);

    await harness.run("setAttributes", { attributes: { plan: "pro", team: "a" } }, 60_000);
    const callsAfterFailure = harness.requests(isUserRequest).length;
    // No timer of its own resends them.
    await harness.advance(10 * 60_000);
    expect(harness.requests(isUserRequest)).toHaveLength(callsAfterFailure);

    server.fail(false);
    await harness.run("setAttributes", { attributes: { plan: "max" } });

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "max", team: "a" } });
    // Sent once: they don't ride along again.
    await harness.run("setAttributes", { attributes: { seat: 2 } });
    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { seat: 2 } });
  });

  test("logout clears them", async () => {
    const harness = await setUpIdentified([]);
    const server = failingThenOk(harness);
    await harness.run("setAttributes", { attributes: { plan: "pro" } }, 60_000);

    await harness.run("logout");
    server.fail(false);
    await harness.run("setUserId", { userId: "user-1" });

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: {} });
  });

  test("an update the server refuses (a 4xx) is not kept: it would fail every later call", async () => {
    const harness = await setUpIdentified([]);
    harness.route(isUserRequest, () => ({ status: 400, body: JSON.stringify({ message: "bad" }) }));
    await harness.run("setAttributes", { attributes: { broken: "x" } });

    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(60))),
    }));
    await harness.run("setAttributes", { attributes: { plan: "pro" } });

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "pro" } });
  });
});

describe("ENG-7620 #13 (shared bug: timer syncs skip the update queue): every /user call goes through it", () => {
  test("the 60 s sync carries the updates still waiting in the queue", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState(),
      user: makeUserState({ userId: "user-1" }, inMinutes(5)),
      setupArgs: { userId: "user-1" },
    });
    harness.route(isUserRequest, () => "network");
    await harness.run("setAttributes", { attributes: { plan: "pro" } }, 60_000);
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1" }, inMinutes(30))),
    }));

    await harness.advance(5 * 60_000);

    expect(userCalls(harness).at(-1)).toEqual({ userId: "user-1", attributes: { plan: "pro" } });
  });

  test("setup's own /user call goes through it too, with setup's attributes", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState(),
      user: makeUserState({ userId: "user-1" }, inMinutes(30)),
    });
    harness.start();

    await harness.run("setup", { ...SETUP, userId: "user-1", attributes: { plan: "pro" } });

    expect(userCalls(harness)).toEqual([{ userId: "user-1", attributes: { plan: "pro" } }]);
  });
});

describe("ENG-7620 #14 (shared bug: a survey in a missing language never shows): it's a rule", () => {
  test("the survey is skipped and SDK Core logs why", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({
            languages: [
              { language: { code: "en" }, default: true, enabled: true },
              { language: { code: "de" }, default: false, enabled: true },
            ],
          }),
        ],
      }),
    });
    await harness.run("setLanguage", { language: "fr" });

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.logs("debug")).toContain('Survey "survey-1" is not available in specified language.');
  });
});

describe("ENG-7620 #15 (shared bug: a changed appUrl or workspaceId is ignored)", () => {
  test("a second setup in the same run is ignored, even with other values", async () => {
    const harness = await createSetUpHarness({ workspace: makeWorkspaceState() });
    const requestCount = harness.requests().length;

    expect(await harness.run("setup", { ...SETUP, workspaceId: "workspace-2" })).toMatchObject({ ok: true });

    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.lastSaved()).toMatchObject({ workspaceId: WORKSPACE_ID });
  });

  test("the next start with other values is a clean start: the saved workspace and user are thrown away", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [makeSurvey({ id: "ws-2-survey" })] }) });
    harness.start({
      saved: makeSavedData({
        user: makeUserState({ userId: "user-1", segments: ["segment-1"] }, inMinutes(60)),
      }),
    });

    await harness.run("setup", { ...SETUP, workspaceId: "workspace-2" });

    expect(harness.messages("storage.remove")).toHaveLength(1);
    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.requests(isEnvironmentRequest)[0].url).toContain("/client/workspace-2/environment");
    expect(harness.lastSaved()).toMatchObject({ workspaceId: "workspace-2", user: makeUserState() });
  });

  test("the next start with another appUrl is a clean start too", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start({ saved: makeSavedData() });

    await harness.run("setup", { ...SETUP, appUrl: "https://eu.formbricks.test" });

    expect(harness.messages("storage.remove")).toHaveLength(1);
    expect(harness.requests(isEnvironmentRequest)[0].url).toMatch(/^https:\/\/eu\.formbricks\.test\//);
  });

  test("force with other values does the clean start right away, closing the open survey", async () => {
    // Segment-1 without filters: the anonymous user after the clean start sees it too.
    const harness = await setUpIdentified([makeSurvey({ segment: { id: SEGMENT.id, hasFilters: false } })]);
    await harness.run("track", { code: "checkout" });
    const showId = harness.showIdOf("survey-1");

    expect(await harness.run("setup", { ...SETUP, workspaceId: "workspace-2", force: true })).toMatchObject({
      ok: true,
    });

    expect(harness.messages("survey.close")).toEqual([{ type: "survey.close", id: showId }]);
    expect(harness.requests(isEnvironmentRequest).at(-1)?.url).toContain("/client/workspace-2/environment");
    expect(harness.lastSaved()).toMatchObject({ workspaceId: "workspace-2", user: makeUserState() });
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  const OTHER_SERVER = "https://eu.formbricks.test";
  const APP_URL_CHANGED = "The app URL changed. Restart the app to use the new server.";

  test("another port on the same host is another server", async () => {
    const harness = await setUpIdentified([]);

    expect(await harness.run("setup", { ...SETUP, appUrl: `${APP_URL}:8443`, force: true })).toMatchObject({
      error: { code: "invalid_input", message: APP_URL_CHANGED },
    });
  });

  test.each([
    ["a forced setup", { force: true }],
    ["a setup that would be ignored", {}],
  ])("%s for another app URL origin is refused, and the running state stays", async (_, extra) => {
    const harness = await setUpIdentified([makeSurvey({ segment: SEGMENT })]);
    const requestCount = harness.requests().length;
    const saved = harness.lastSaved();

    expect(await harness.run("setup", { ...SETUP, appUrl: OTHER_SERVER, ...extra })).toEqual({
      type: "command.result",
      id: expect.any(String) as string,
      error: { code: "invalid_input", message: APP_URL_CHANGED },
    });

    expect(harness.logs("error")).toContain(APP_URL_CHANGED);
    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.lastSaved()).toEqual(saved);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("after a failed first setup, a setup for another app URL origin is refused too", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start();
    expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "network_error" } });

    expect(await harness.run("setup", { ...SETUP, appUrl: OTHER_SERVER, force: true })).toMatchObject({
      error: { code: "invalid_input", message: APP_URL_CHANGED },
    });
    expect(harness.requests().filter((request) => new URL(request.url).origin === OTHER_SERVER)).toEqual([]);
  });

  test("the same origin with another path, a trailing slash or the default port is the same server", async () => {
    const harness = await setUpIdentified([]);

    for (const appUrl of [
      `${APP_URL}/`,
      `${APP_URL}/formbricks`,
      "HTTPS://App.Formbricks.test",
      `${APP_URL}:443`,
    ]) {
      expect(await harness.run("setup", { ...SETUP, appUrl, force: true }), appUrl).toMatchObject({
        ok: true,
      });
    }
  });

  test("force with the same values fetches the workspace and the user again", async () => {
    const harness = await setUpIdentified([]);
    const environmentCalls = harness.requests(isEnvironmentRequest).length;
    const userCallCount = harness.requests(isUserRequest).length;

    expect(await harness.run("setup", { ...SETUP, force: true })).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(environmentCalls + 1);
    expect(harness.requests(isUserRequest)).toHaveLength(userCallCount + 1);
    expect(harness.messages("storage.remove")).toHaveLength(1);
  });
});

describe("ENG-7620 #16 (ENG-7623 #10): the language matcher", () => {
  const regionalSurvey = makeSurvey({
    autoSelectLanguage: true,
    languages: [
      { language: { code: "en-US" }, default: true, enabled: true },
      { language: { code: "de-DE" }, default: false, enabled: true },
    ],
  });

  test("SDK Core runs the shared matcher on mobile too: an explicit 'de' finds 'de-DE'", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
    });
    await harness.run("setLanguage", { language: "de" });

    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("de-DE");
  });

  test("a mobile shell passes no preferred languages, so browser language does nothing there", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
    });

    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("default");
  });

  test("the survey's language never overwrites the user's", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [regionalSurvey] }),
      start: { preferredLanguages: ["de-DE"] },
    });

    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-1") });
    await harness.settle();

    expect(harness.messages("survey.show")[0].props.languageCode).toBe("de-DE");
    const { user } = harness.lastSaved() as { user: { data: { language?: string } } };
    expect(user.data.language).toBeUndefined();
  });
});

describe("ENG-7620 comment #11: surveys with no segment", () => {
  test("no change: an anonymous visitor sees a survey whose segment has no filters", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "open", segment: OPEN_SEGMENT }),
          makeSurvey({ id: "targeted", segment: SEGMENT }),
        ],
      }),
    });

    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual(["open"]);
  });
});
