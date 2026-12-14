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
 * ENG-7620's setup rules, driven through the bridge: when the SDK counts as set up (#8), and a
 * changed appUrl or workspaceId (#15). The other rules are in `one-behavior.test.ts`.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const SEGMENT = { id: "segment-1", hasFilters: true };
const OPEN_SEGMENT = { id: "open", hasFilters: false };

/** Set up with `user-1` identified in segment-1; later `/user` calls answer with the same state. */
const setUpIdentified = async (surveys: TWorkspaceStateSurvey[]): Promise<THarness> =>
  createSetUpHarness({
    workspace: makeWorkspaceState({ surveys }),
    user: makeUserState({ userId: "user-1", segments: [SEGMENT.id] }, inMinutes(60)),
    setupArgs: { userId: "user-1" },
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
    // The SDK still runs on the first server, so the host hears no failure.
    expect(harness.events("formbricks_setup_failed")).toEqual([]);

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

  test("a setup whose app URL is not a string is announced as failed", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start();
    await harness.run("setup", SETUP, 60_000);

    await harness.run("setup", { ...SETUP, appUrl: 42 });

    expect(harness.events("formbricks_setup_failed")).toEqual([
      { reason: "network_error" },
      { reason: "unknown" },
    ]);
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
