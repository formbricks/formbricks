import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSettings,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness, isEnvironmentRequest } from "@/tests/harness";

/*
 * Moved from packages/js-core/src/lib/workspace/tests/state.test.ts and lib/common/tests/api.test.ts,
 * and driven through the bridge: the environment request goes out as `http.request`, and the fetched
 * state shows in the saved data and in whether setup succeeds.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };

const startFresh = async (build: "mobile" | "web" = "mobile"): Promise<THarness> => {
  const harness = await createHarness({ build });
  harness.start();
  return harness;
};

describe("fetching the workspace state", () => {
  test("keeps the state the server sent", async () => {
    const workspace = makeWorkspaceState({ surveys: [makeSurvey({ id: "survey-a" })] });
    const harness = await startFresh();
    harness.serve({ workspace });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.lastSaved()).toMatchObject({ workspace });
  });

  test("reads the server's `workspace` key as `settings`", async () => {
    const settings = makeSettings({ placement: "topLeft" });
    const harness = await startFresh();
    harness.route(isEnvironmentRequest, () => ({
      status: 200,
      body: JSON.stringify({
        data: { expiresAt: inMinutes(60), data: { surveys: [], actionClasses: [], workspace: settings } },
      }),
    }));

    await harness.run("setup", SETUP);

    expect(harness.lastSaved()).toMatchObject({ workspace: { data: { settings } } });
    expect(harness.lastSaved()).not.toHaveProperty("workspace.data.workspace");
  });

  test("the web build keeps how far the device clock is behind the server's; the mobile build doesn't", async () => {
    vi.setSystemTime(Date.parse("2026-10-20T01:50:00.000Z"));
    const workspace = { ...makeWorkspaceState(), serverTime: "2026-10-20T02:00:00.000Z" };

    const web = await startFresh("web");
    vi.setSystemTime(Date.parse("2026-10-20T01:50:00.000Z"));
    web.serve({ workspace });
    await web.run("setup", SETUP);
    expect(web.lastSaved()).toMatchObject({ workspace: { clockOffset: 10 * 60_000 } });

    const mobile = await startFresh("mobile");
    mobile.serve({ workspace });
    await mobile.run("setup", SETUP);
    expect(mobile.lastSaved()).not.toHaveProperty("workspace.clockOffset");
  });

  test("every fetch is followed by workspace_refreshed, ok or not", async () => {
    const ok = await startFresh();
    ok.serve({ workspace: makeWorkspaceState() });
    await ok.run("setup", SETUP);
    expect(ok.events("workspace_refreshed")).toEqual([{ ok: true }]);

    const failed = await startFresh();
    failed.route(isEnvironmentRequest, () => "network");
    await failed.run("setup", SETUP);
    expect(failed.events("workspace_refreshed")).toEqual([{ ok: false }]);
  });

  test.each([
    ["a network error", "network" as const, "network_error"],
    [
      "a 404",
      { status: 404, body: JSON.stringify({ code: "not_found", message: "Not found" }) },
      "network_error",
    ],
    [
      "a 403",
      { status: 403, body: JSON.stringify({ code: "forbidden", message: "Access denied" }) },
      "forbidden",
    ],
    ["a body that isn't JSON", { status: 200, body: "<html>" }, "network_error"],
  ])("a failed first fetch (%s) fails setup", async (_case, reply, code) => {
    const harness = await startFresh();
    harness.route(isEnvironmentRequest, () => reply);

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code } });
  });

  // A `Cache-Control` header would make a browser send a CORS preflight, which a server older than 6.3
  // fails for `/targeting`: the browser then hides the 404 and SDK Core could not fall back.
  test("in debug mode, skips caches with a query parameter, never a header, and still falls back", async () => {
    const debug = await createHarness();
    debug.serve({ workspace: makeWorkspaceState() });
    debug.start({ debug: true });

    expect(await debug.run("setup", SETUP)).toMatchObject({ ok: true });

    const [targeting, environment] = debug.requests((request) => request.method === "GET");
    for (const request of [targeting, environment]) {
      expect(request.headers).toEqual({});
      expect(request.url).toMatch(/\?sdk=ios&core=[^&]+&nocache=\d+$/);
    }
    expect(targeting.url).toContain("/targeting?");
    expect(environment.url).toContain("/environment?");
  });

  test("outside debug mode, adds no cache parameter", async () => {
    const harness = await startFresh();
    harness.serve({ workspace: makeWorkspaceState() });

    await harness.run("setup", SETUP);

    expect(harness.requests(isEnvironmentRequest)[0].url).not.toContain("nocache");
  });
});

describe("the 60 s workspace check", () => {
  const setUpExpiringIn = async (minutes: number): Promise<THarness> => {
    const harness = await startFresh();
    harness.serve({ workspace: makeWorkspaceState({ expiresAt: inMinutes(minutes) }) });
    await harness.run("setup", SETUP);
    return harness;
  };

  test("refreshes an expired state and keeps the new one", async () => {
    const harness = await setUpExpiringIn(0.5);
    const fresh = makeWorkspaceState({ surveys: [makeSurvey({ id: "fresh" })], expiresAt: inMinutes(60) });
    harness.serve({ workspace: fresh });

    await harness.advance(60_000);

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(2);
    expect(harness.lastSaved()).toMatchObject({ workspace: fresh, filteredSurveys: [{ id: "fresh" }] });
  });

  test("filters the refreshed surveys for the user after the fetch, not the one before it", async () => {
    const harness = await setUpExpiringIn(0.5);
    const segment = { id: "segment-1", hasFilters: true };
    harness.serve({ user: makeUserState({ userId: "user-1", segments: [segment.id] }, inMinutes(30)) });
    await harness.run("setUserId", { userId: "user-1" });
    harness.route(isEnvironmentRequest, () => "hang");
    await harness.advance(60_000);
    const refresh = harness.requests(isEnvironmentRequest).at(-1);

    await harness.run("logout");
    const fresh = makeWorkspaceState({ surveys: [makeSurvey({ id: "segmented", segment })] });
    harness.respond(refresh?.id ?? "", { status: 200, body: environmentBody(fresh) });
    await harness.settle();

    expect(harness.lastSaved()).toMatchObject({ workspace: fresh, filteredSurveys: [] });
  });

  test("a refresh that comes back after a forced setup moved to another workspace is dropped", async () => {
    const harness = await setUpExpiringIn(0.5);
    const newer = makeWorkspaceState({ surveys: [makeSurvey({ id: "workspace-2-survey" })] });
    harness.route(isEnvironmentRequest, (request) =>
      request.url.includes("/workspace-2/") ? { status: 200, body: environmentBody(newer) } : "hang"
    );
    await harness.advance(60_000);
    const refresh = harness.requests(isEnvironmentRequest).at(-1);

    expect(await harness.run("setup", { ...SETUP, workspaceId: "workspace-2", force: true })).toMatchObject({
      ok: true,
    });
    const stale = makeWorkspaceState({ surveys: [makeSurvey({ id: "workspace-1-survey" })] });
    harness.respond(refresh?.id ?? "", { status: 200, body: environmentBody(stale) });
    await harness.settle();

    expect(harness.lastSaved()).toMatchObject({
      workspaceId: "workspace-2",
      workspace: newer,
      filteredSurveys: [{ id: "workspace-2-survey" }],
    });
  });

  test("doesn't fetch while the state is still valid", async () => {
    const harness = await setUpExpiringIn(30);

    await harness.advance(5 * 60_000);

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });

  test("on a failed refresh, extends the state 30 minutes and tries again later", async () => {
    const harness = await setUpExpiringIn(0.5);
    harness.route(isEnvironmentRequest, () => ({ status: 500, body: JSON.stringify({ message: "down" }) }));

    // ENG-7620 #3: the check's request is tried 2 more times, 1 s and then 3 s later, before it fails.
    await harness.advance(64_000);
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(4);

    expect(harness.logs("error")).toContainEqual(expect.stringContaining("Error during expiry check"));
    const { workspace } = harness.lastSaved() as { workspace: { expiresAt: string } };
    expect(new Date(workspace.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);

    harness.route(isEnvironmentRequest, () => ({ status: 200, body: environmentBody(makeWorkspaceState()) }));
    await harness.advance(31 * 60_000);
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(5);
  });
});
