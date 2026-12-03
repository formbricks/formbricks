import { afterEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSavedData,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { type THarness, createHarness, isEnvironmentRequest, isUserRequest } from "@/tests/harness";
import { DESKTOP, FRESH_STORAGE, PAGE } from "@/web/tests/web-harness";

/*
 * Moved from packages/js-core/src/lib/common/tests/setup.test.ts, setup-appearance.test.ts, status.test.ts
 * and config.test.ts, and driven through the bridge: `start.saved` stands in for `localStorage`, the
 * `setup` command for `setup()`, and `http.request` for the mocked fetches.
 *
 * Not moved, because they test web-only parts that move with the web shell (ENG-7732/ENG-7734): the
 * page count before the workspace state arrives, the debug panel script, the cached creatives, the
 * renderer prefetch and the live region.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const EPOCH = new Date(0).toISOString();

const startWith = async (saved: string | null, start: Record<string, unknown> = {}): Promise<THarness> => {
  const harness = await createHarness();
  harness.serve({ workspace: makeWorkspaceState() });
  harness.start({ saved, ...start });
  return harness;
};

/** Saved data from before the workspace rename, as the old JS Core could still find it. */
const legacySaved = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ appUrl: APP_URL, environmentId: WORKSPACE_ID, ...extra });

/** Parsed `storage.save` values, in order. */
const savedValues = (harness: THarness): Record<string, unknown>[] =>
  harness.messages("storage.save").map((message) => JSON.parse(message.value) as Record<string, unknown>);

describe("setup", () => {
  test("a second setup is answered ok without syncing or announcing readiness again", async () => {
    const harness = await startWith(null);
    await harness.run("setup", SETUP);
    const requestCount = harness.requests().length;

    const second = await harness.run("setup", SETUP);

    expect(second).toMatchObject({ ok: true });
    expect(harness.requests()).toHaveLength(requestCount);
    expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
    expect(harness.logs("debug")).toContain("Already set up, skipping setup.");
  });

  test.each([
    ["no workspaceId or environmentId", { appUrl: APP_URL }],
    ["an empty environmentId and no workspaceId", { environmentId: "", appUrl: APP_URL }],
    ["no appUrl", { workspaceId: WORKSPACE_ID, appUrl: "" }],
  ])("fails with %s, without announcing readiness", async (_case, args) => {
    const harness = await startWith(null);

    const result = await harness.run("setup", args);

    // The old JS Core returned `missing_field`; the bridge maps it to `invalid_input` (ENG-7623 #7).
    expect(result).toMatchObject({ error: { code: "invalid_input" } });
    expect(harness.events("formbricks_setup_successful")).toEqual([]);
    expect(harness.requests()).toEqual([]);
  });

  test("succeeds with workspaceId, saves it and announces readiness once with it", async () => {
    const harness = await startWith(null);

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    // ENG-7623 #16: the environment request names the platform and SDK Core's version.
    expect(harness.requests(isEnvironmentRequest)[0].url).toMatch(
      new RegExp(`^${APP_URL}/api/v1/client/${WORKSPACE_ID}/environment\\?sdk=ios&core=\\d+\\.\\d+\\.\\d+$`)
    );
    expect(harness.lastSaved()).toMatchObject({ workspaceId: WORKSPACE_ID });
    expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
  });

  test("prefers workspaceId over environmentId when both are given", async () => {
    const harness = await startWith(null);

    await harness.run("setup", { workspaceId: WORKSPACE_ID, environmentId: "env-456", appUrl: APP_URL });

    expect(harness.requests(isEnvironmentRequest)[0].url).toContain(`/client/${WORKSPACE_ID}/`);
  });

  test("accepts environmentId alone, with a deprecation line", async () => {
    const harness = await startWith(null);

    expect(await harness.run("setup", { environmentId: WORKSPACE_ID, appUrl: APP_URL })).toMatchObject({
      ok: true,
    });
    expect(harness.logs("debug")).toContain(
      "environmentId is deprecated and will be removed in a future version. Please use workspaceId instead."
    );
  });

  test("accepts the old init shape, with apiHost for appUrl", async () => {
    const harness = await startWith(null);

    expect(await harness.run("setup", { environmentId: WORKSPACE_ID, apiHost: APP_URL })).toMatchObject({
      ok: true,
    });
    expect(harness.requests(isEnvironmentRequest)[0].url.startsWith(APP_URL)).toBe(true);
  });

  test("identifies the user the old init shape names during setup", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState(),
      user: makeUserState({ userId: "user-1" }, inMinutes(30)),
    });
    harness.start();

    await harness.run("setup", { ...SETUP, userId: "user-1", attributes: { plan: "pro" } });

    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: { plan: "pro" },
    });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });
  });
});

describe("the error state", () => {
  const inErrorState = (expiresAt: string) =>
    makeSavedData({
      workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }),
      status: { value: "error", expiresAt },
    });

  test("in debug mode, a saved error state is reset and setup returns", async () => {
    const harness = await startWith(inErrorState(inMinutes(5)), { debug: true });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.logs("debug")).toContain(
      "Formbricks is in error state, but debug mode is active. Resetting config and continuing."
    );
    expect(harness.messages("storage.remove")).toHaveLength(1);
  });

  test("a saved error state that hasn't expired skips setup: no request, nothing reset", async () => {
    const harness = await startWith(inErrorState(inMinutes(5)));

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests()).toEqual([]);
    expect(harness.messages("storage.remove")).toEqual([]);
    expect(await harness.run("track", { code: "checkout" })).toMatchObject({ error: { code: "not_setup" } });
  });

  test("an expired error state lets setup continue", async () => {
    const harness = await startWith(inErrorState(inMinutes(-1)));

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });

  test("a failed first setup saves a 10-minute error state, which the next start obeys", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => ({
      status: 403,
      body: JSON.stringify({ code: "forbidden", message: "No access" }),
    }));
    harness.start();

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "forbidden" } });

    const errorState = savedValues(harness).at(-1) as { status: { expiresAt: string } } | undefined;
    expect(errorState).toEqual({ status: { value: "error", expiresAt: expect.any(String) } });
    const errorFor = new Date(errorState?.status.expiresAt ?? 0).getTime() - Date.now();
    expect(errorFor).toBeGreaterThan(9.9 * 60_000);
    expect(errorFor).toBeLessThanOrEqual(10 * 60_000);
    expect(harness.logs("error")).toContain(
      "Authorization error (status 403): check the workspace ID and app URL."
    );

    const next = await startWith(harness.messages("storage.save").at(-1)?.value ?? null);
    expect(await next.run("setup", SETUP)).toMatchObject({ ok: true });
    expect(next.requests()).toEqual([]);
  });

  test("a web setup still waits out a saved error state", async () => {
    const harness = await createHarness({ build: "web" });
    harness.serve({ workspace: makeWorkspaceState() });
    harness.start({ platform: "web-shell", saved: inErrorState(inMinutes(5)) });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests()).toEqual([]);
  });

  test("setup with force skips a saved error state", async () => {
    const harness = await startWith(inErrorState(inMinutes(5)));

    expect(await harness.run("setup", { ...SETUP, force: true })).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    expect(harness.events("formbricks_setup_successful")).toEqual([{ workspaceId: WORKSPACE_ID }]);
  });

  /** An error state as a failed first setup saves it, still holding the untied Old SDK user. */
  const errorStateWithOldSdkUser = (): string =>
    JSON.stringify({
      status: { value: "error", expiresAt: inMinutes(5) },
      user: makeUserState({ displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60) }] }),
    });

  test("setup with force keeps the untied Old SDK user the error state holds", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState({
        surveys: [makeSurvey({ id: "survey-once", displayOption: "displayOnce" })],
      }),
    });
    harness.start({ saved: errorStateWithOldSdkUser() });

    expect(await harness.run("setup", { ...SETUP, force: true })).toMatchObject({ ok: true });
    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({
      workspaceId: WORKSPACE_ID,
      user: { data: { displays: [{ surveyId: "survey-once" }] } },
    });
  });

  test("cleanup drops a saved error state and, like logout, its user: the next setup runs", async () => {
    const harness = await startWith(errorStateWithOldSdkUser());

    expect(await harness.run("cleanup")).toMatchObject({ ok: true });
    expect(harness.messages("storage.remove")).toHaveLength(1);

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    expect(harness.lastSaved()).toMatchObject({ workspaceId: WORKSPACE_ID, user: makeUserState() });
  });

  test("cleanup after a failed first setup drops the error state it saved, so the next start runs", async () => {
    const harness = await createHarness();
    harness.route(isEnvironmentRequest, () => "network");
    harness.start();
    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "network_error" } });

    await harness.run("cleanup");

    const storageWrites = harness.sent.filter(
      ({ type }) => type === "storage.save" || type === "storage.remove"
    );
    expect(storageWrites.at(-1)).toEqual({ type: "storage.remove" });
  });

  test("cleanup leaves saved data that holds no error state alone", async () => {
    const harness = await startWith(makeSavedData());

    await harness.run("cleanup");

    expect(harness.messages("storage.remove")).toEqual([]);
  });
});

describe("saved state", () => {
  test("uses a matching saved state and refreshes what expired: workspace and identified user", async () => {
    const serverUser = makeUserState({ userId: "user-abc", segments: ["segment-1"] }, inMinutes(30));
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ id: "fresh" })] }),
      user: serverUser,
    });
    harness.start({
      saved: makeSavedData({
        workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }),
        user: makeUserState({ userId: "user-abc" }, inMinutes(-1)),
      }),
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-abc",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({
      user: serverUser,
      workspace: { data: { surveys: [{ id: "fresh" }] } },
      filteredSurveys: [],
    });
    // Nothing was reset: the saved state was reused.
    expect(harness.messages("storage.remove")).toEqual([]);
  });

  test("an expired anonymous user state goes back to the default, with no /user call", async () => {
    const harness = await startWith(
      makeSavedData({
        user: makeUserState({ displays: [{ surveyId: "s", createdAt: inMinutes(-5) }] }, inMinutes(-1)),
      })
    );

    await harness.run("setup", SETUP);

    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });
  });

  test.each([
    [
      "workspace state",
      { workspace: makeWorkspaceState({ expiresAt: inMinutes(-1) }), user: makeUserState() },
    ],
    [
      "user state",
      { workspace: makeWorkspaceState(), user: makeUserState({ userId: "user-abc" }, inMinutes(-1)) },
    ],
  ])(
    "a failed %s refresh leaves the SDK not set up, and the 60 s check tries again",
    async (_state, saved) => {
      const harness = await createHarness();
      harness.route(
        () => true,
        () => "network"
      );
      harness.start({ saved: makeSavedData(saved) });

      expect(await harness.run("setup", SETUP, 60_000)).toMatchObject({ error: { code: "network_error" } });

      expect(await harness.run("track", { code: "checkout" })).toMatchObject({
        error: { code: "not_setup" },
      });
      // ENG-7620 #4: the old JS Core started no 60 s check after a failed refresh; now it tries again.
      const requestCount = harness.requests().length;
      await harness.advance(60_000);
      expect(harness.requests().length).toBeGreaterThan(requestCount);
    }
  );

  test("without a matching saved state, resets, fetches the workspace and starts anonymous", async () => {
    const workspace = makeWorkspaceState({ surveys: [makeSurvey({ id: "survey-a" })] });
    const harness = await createHarness();
    harness.serve({ workspace });
    harness.start({ saved: makeSavedData({ workspaceId: "another-workspace" }) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.logs("debug")).toContain(
      "No valid configuration found. Resetting config and creating new one."
    );
    expect(harness.sent.find((message) => message.type.startsWith("storage."))).toEqual({
      type: "storage.remove",
    });
    expect(harness.lastSaved()).toMatchObject({
      appUrl: APP_URL,
      workspaceId: WORKSPACE_ID,
      user: makeUserState(),
      workspace,
      filteredSurveys: [{ id: "survey-a" }],
    });
  });

  test("with nothing saved, logs that no configuration was found", async () => {
    const harness = await startWith(null);

    await harness.run("setup", SETUP);

    expect(harness.logs("debug")).toContain("No existing configuration found.");
  });

  test("starts both 60 s checks once set up", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ expiresAt: inMinutes(0.5) }) });
    harness.start();
    await harness.run("setup", SETUP);
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);

    await harness.advance(60_000);

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(2);
  });
});

describe("saved data from before the workspace rename", () => {
  const DEFAULT_USER = makeUserState();
  const LEGACY_USER_DATA = {
    userId: "user-1",
    contactId: "contact-1",
    segments: ["segment-1"],
    displays: [],
    responses: [],
    lastDisplayAt: null,
  };

  test("a user-less config is migrated with the default user, then reset and synced", async () => {
    const harness = await startWith(legacySaved());

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ workspaceId: WORKSPACE_ID, user: DEFAULT_USER });
    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });

  test("a user without data is replaced by the default user", async () => {
    const harness = await startWith(legacySaved({ user: {} }));

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ workspaceId: WORKSPACE_ID, user: DEFAULT_USER });
  });

  test("a user with data but no expiresAt keeps its data", async () => {
    const data = { ...DEFAULT_USER.data };
    const harness = await startWith(legacySaved({ user: { data } }));

    await harness.run("setup", SETUP);

    expect(savedValues(harness)[0]).toMatchObject({ user: { expiresAt: null, data } });
  });

  test("an identified user is kept and re-identified, not turned anonymous", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState(),
      user: makeUserState(LEGACY_USER_DATA, inMinutes(30)),
    });
    harness.start({ saved: legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      user: { expiresAt: null, data: LEGACY_USER_DATA },
    });
    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });
  });

  // The migrated config belongs to WORKSPACE_ID on APP_URL. Either mismatch means a different
  // integration, whose user must not be carried across.
  test.each([
    ["workspace", { workspaceId: "workspace-999", appUrl: APP_URL }],
    ["app URL", { workspaceId: WORKSPACE_ID, appUrl: "https://other.formbricks.test" }],
  ])("does not carry a migrated user into a different %s", async (_label, args) => {
    const harness = await startWith(legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }));

    expect(await harness.run("setup", args)).toMatchObject({ ok: true });

    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: null } } });
  });

  test("keeps the migrated user, expired, when identifying it fails", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => "network");
    harness.start({ saved: legacySaved({ user: { expiresAt: null, data: LEGACY_USER_DATA } }) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    // The migration is one-shot, so a failed sync must not save the anonymous default; kept expired, so
    // the next start retries the sync.
    expect(harness.lastSaved()).toMatchObject({ user: { expiresAt: EPOCH, data: LEGACY_USER_DATA } });
  });

  test("repairs a user whose data holds the wrong types", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState() });
    harness.route(isUserRequest, () => "network");
    harness.start({
      saved: legacySaved({
        user: { data: { userId: "user-1", displays: null, responses: [], segments: [] } },
      }),
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(savedValues(harness)[0]).toMatchObject({ user: { data: { displays: [] } } });
  });

  test("re-syncs a migrated user whose data had to be completed", async () => {
    // `segments` is missing. Completed to [] and trusted, it would show an identified user no surveys.
    const harness = await createHarness();
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState({ userId: "user-1", segments: ["segment-1"] }, inMinutes(30))),
    }));
    harness.start({
      saved: legacySaved({
        environment: { expiresAt: inMinutes(60), data: { surveys: [], settings: {} } },
        // Not expired on its own: only the repair marks it for a re-sync.
        user: {
          expiresAt: inMinutes(60),
          data: { userId: "user-1", contactId: "contact-1", displays: [], responses: [] },
        },
      }),
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { segments: ["segment-1"] } } });
  });

  test("completes a user whose data is present but empty, expired so setup re-syncs", async () => {
    const harness = await startWith(legacySaved({ user: { data: {} } }));

    await harness.run("setup", SETUP);

    expect(savedValues(harness)[0]).toMatchObject({ user: { expiresAt: EPOCH, data: DEFAULT_USER.data } });
  });
});

describe("logout (the old tearDown)", () => {
  test("resets the saved user to the default", async () => {
    const harness = await createHarness();
    harness.serve({
      workspace: makeWorkspaceState(),
      user: makeUserState({ userId: "user-1" }, inMinutes(30)),
    });
    harness.start();
    await harness.run("setup", SETUP);
    await harness.run("setUserId", { userId: "user-1" });
    expect(harness.lastSaved()).toMatchObject({ user: { data: { userId: "user-1" } } });

    await harness.run("logout");

    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });
  });
});

describe("appearance at setup", () => {
  test("applies the appearance before setup and keeps it out of the saved data", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });
    harness.start();

    await harness.run("setup", { ...SETUP, appearance: "dark" });
    await harness.run("track", { code: "checkout" });

    expect(harness.messages("survey.show")[0].props.appearance).toBe("dark");
    expect(harness.lastSaved()).not.toHaveProperty("appearance");
  });

  test("setAppearance works before setup and refuses an unknown value", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });
    harness.start();

    expect(await harness.run("setAppearance", { appearance: "system" })).toMatchObject({ ok: true });
    expect(await harness.run("setAppearance", { appearance: "neon" })).toMatchObject({
      error: { code: "invalid_input" },
    });
    expect(harness.logs("warn")).toContain('Unknown appearance "neon", keeping the current one');

    await harness.run("setup", SETUP);
    await harness.run("track", { code: "checkout" });
    expect(harness.messages("survey.show")[0].props.appearance).toBe("system");
  });
});
