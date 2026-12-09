import { afterEach, describe, expect, test, vi } from "vitest";
import { SETUP, fullSurvey, setUp, shownSurvey, track } from "@/tests/fetch-on-demand";
import {
  inMinutes,
  makeSavedData,
  makeSettings,
  makeTargetingList,
  makeUserState,
  makeWorkspaceState,
  toTargetingSurvey,
} from "@/tests/fixtures";
import { createHarness, isEnvironmentRequest, isSurveyRequest, isTargetingRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { DESKTOP, FRESH_STORAGE, PAGE } from "@/web/tests/web-harness";

/*
 * ENG-7906, ADR 0073: where SDK Core saves the Targeting list, and what it does with the saved data it
 * finds. The fake server here is 6.3+ unless a test leaves the Targeting list unserved (404).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * What the old JS Core saved after its own refetch: a full environment state, unexpired, with a field
 * SDK Core doesn't know. Its survey has the same trigger as the Targeting list's.
 */
const oldJsCoreWorkspace = () => ({
  ...makeWorkspaceState({ surveys: [fullSurvey({ id: "survey-old" })], expiresAt: inMinutes(30) }),
  savedByOldJsCore: true,
});

describe("the saved data on a 6.3+ server (ENG-7906)", () => {
  const settings = makeSettings({ recontactDays: 3 });
  const isLongPast = (date: unknown): boolean => new Date(date as string).getTime() < Date.now() - 60_000;

  const startWithSaved = async (
    saved: Parameters<typeof makeSavedData>[0],
    surveys: TWorkspaceStateSurvey[]
  ) => {
    const harness = await createHarness();
    harness.serveTargeting({ surveys, settings });
    harness.start({ saved: makeSavedData(saved) });
    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    return harness;
  };

  test("the Targeting list goes under `targeting`, never into `workspace.data`", async () => {
    const survey = fullSurvey();
    const harness = await setUp([survey], { settings });

    const saved = harness.lastSaved() as {
      targeting: { expiresAt: string };
      workspace: { data: { surveys: unknown[] } };
    };
    expect(saved).toMatchObject({
      targeting: { data: { surveys: [toTargetingSurvey(survey)], settings } },
    });
    expect(new Date(saved.targeting.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(saved.workspace.data.surveys).toEqual([]);
  });

  test("with no workspace saved, writes an expired one with no surveys and the real settings and actions", async () => {
    const survey = fullSurvey();
    const harness = await setUp([survey], { settings });

    const { workspace } = harness.lastSaved() as { workspace: { expiresAt: string; data: unknown } };
    expect(isLongPast(workspace.expiresAt)).toBe(true);
    expect(workspace).toEqual({
      expiresAt: workspace.expiresAt,
      data: { ...makeTargetingList({ surveys: [survey], settings }).data, surveys: [] },
    });
  });

  test("a saved Targeting list without a workspace gets the expired one on its next refresh", async () => {
    const survey = fullSurvey();
    const harness = await startWithSaved(
      {
        workspace: null,
        targeting: makeTargetingList({ surveys: [survey], settings, expiresAt: inMinutes(-1) }),
      },
      [survey]
    );

    expect(harness.requests(isTargetingRequest)).toHaveLength(1);
    const { workspace } = harness.lastSaved() as { workspace: { expiresAt: string; data: { surveys: [] } } };
    expect(isLongPast(workspace.expiresAt)).toBe(true);
    expect(workspace.data.surveys).toEqual([]);
  });

  test("a fresh saved Targeting list without a workspace gets the expired one with no fetch, and keeps the user", async () => {
    const survey = fullSurvey();
    const user = makeUserState({ displays: [{ surveyId: "survey-old", createdAt: inMinutes(-5) }] });
    const targeting = makeTargetingList({ surveys: [survey], settings, expiresAt: inMinutes(30) });
    const harness = await startWithSaved({ workspace: null, targeting, user }, [survey]);

    expect(harness.requests(isTargetingRequest)).toEqual([]);
    const saved = harness.lastSaved() as { workspace: { expiresAt: string; data: { surveys: [] } } };
    expect(saved).toMatchObject({ targeting, user });
    expect(isLongPast(saved.workspace.expiresAt)).toBe(true);
    expect(saved.workspace.data).toEqual({ ...targeting.data, surveys: [] });
  });

  test("a broken saved Targeting list is dropped alone: the user and their displays stay", async () => {
    const survey = fullSurvey();
    const user = makeUserState({ displays: [{ surveyId: "survey-old", createdAt: inMinutes(-5) }] });
    const brokenTargeting = { expiresAt: inMinutes(30), data: { surveys: "broken" } };
    const harness = await startWithSaved(
      {
        workspace: makeWorkspaceState({ expiresAt: new Date(0).toISOString() }),
        targeting: brokenTargeting as unknown as ReturnType<typeof makeTargetingList>,
        user,
      },
      [survey]
    );

    expect(harness.requests(isTargetingRequest)).toHaveLength(1);
    expect(harness.lastSaved()).toMatchObject({
      user,
      targeting: { data: { surveys: [toTargetingSurvey(survey)] } },
    });
  });

  test("a saved Targeting list missing its action classes and settings is dropped alone (web build)", async () => {
    const survey = fullSurvey();
    const user = makeUserState({ displays: [{ surveyId: "survey-old", createdAt: inMinutes(-5) }] });
    const harness = await createHarness({ build: "web" });
    harness.serveTargeting({ surveys: [survey], settings });
    harness.start({
      platform: "web-shell",
      saved: makeSavedData({
        workspace: makeWorkspaceState({ expiresAt: new Date(0).toISOString() }),
        targeting: { expiresAt: inMinutes(30), data: { surveys: [] } } as unknown as ReturnType<
          typeof makeTargetingList
        >,
        user,
      }),
    });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    expect(harness.lastSaved()).toMatchObject({
      user,
      targeting: { data: { surveys: [toTargetingSurvey(survey)], settings } },
    });
  });

  test("a workspace already saved is left as it is through the refetch, and its surveys never show", async () => {
    const survey = fullSurvey();
    const workspace = oldJsCoreWorkspace();
    const harness = await startWithSaved(
      { workspace, targeting: makeTargetingList({ surveys: [survey], expiresAt: inMinutes(-1) }) },
      [survey]
    );

    await track(harness);

    expect(harness.requests(isTargetingRequest)).toHaveLength(1);
    expect(harness.requests(isEnvironmentRequest)).toEqual([]);
    expect(harness.lastSaved()?.workspace).toEqual(workspace);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a saved Targeting list is read over a saved workspace, and each survey is fetched when it shows", async () => {
    const survey = fullSurvey();
    const harness = await startWithSaved(
      { workspace: oldJsCoreWorkspace(), targeting: makeTargetingList({ surveys: [survey] }) },
      [survey]
    );

    await track(harness);

    expect(harness.requests(isTargetingRequest)).toEqual([]);
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("the 60 s refresh of an expired Targeting list leaves the saved workspace alone", async () => {
    const workspace = oldJsCoreWorkspace();
    const harness = await startWithSaved(
      { workspace, targeting: makeTargetingList({ surveys: [fullSurvey()], expiresAt: inMinutes(0.5) }) },
      [fullSurvey()]
    );
    expect(harness.requests(isTargetingRequest)).toEqual([]);

    await harness.advance(60_000);

    expect(harness.requests(isTargetingRequest)).toHaveLength(1);
    const saved = harness.lastSaved() as { workspace: unknown; targeting: { expiresAt: string } };
    expect(saved.workspace).toEqual(workspace);
    expect(new Date(saved.targeting.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  test("a failed 60 s refresh puts off the Targeting list's expiry, not the workspace's", async () => {
    const workspace = oldJsCoreWorkspace();
    const harness = await startWithSaved(
      { workspace, targeting: makeTargetingList({ surveys: [fullSurvey()], expiresAt: inMinutes(0.5) }) },
      [fullSurvey()]
    );
    harness.route(isTargetingRequest, () => ({ status: 500, body: "{}" }));

    // The check's request and its 2 retries, 1 s and then 3 s later.
    await harness.advance(64_000);

    const saved = harness.lastSaved() as { workspace: unknown; targeting: { expiresAt: string } };
    expect(saved.workspace).toEqual(workspace);
    expect(new Date(saved.targeting.expiresAt).getTime()).toBeGreaterThan(Date.now() + 20 * 60_000);
  });
});

describe("the saved data on the /environment fallback", () => {
  test("saves the environment state under `workspace` as before, and no `targeting`", async () => {
    const environment = makeWorkspaceState({ surveys: [fullSurvey()] });
    const harness = await createHarness();
    harness.serve({ workspace: environment });
    harness.start();
    await harness.run("setup", SETUP);

    const saved = harness.lastSaved();
    expect(saved).not.toHaveProperty("targeting");
    expect(saved?.workspace).toEqual(environment);
  });

  test("after a downgrade, the environment state replaces the saved Targeting list and nothing is fetched", async () => {
    const survey = fullSurvey();
    const environment = makeWorkspaceState({ surveys: [survey] });
    const harness = await createHarness();
    harness.serve({ workspace: environment });
    harness.start({
      saved: makeSavedData({
        workspace: makeWorkspaceState({
          surveys: [fullSurvey({ id: "survey-old" })],
          expiresAt: inMinutes(30),
        }),
        targeting: makeTargetingList({ surveys: [survey], expiresAt: inMinutes(-1) }),
      }),
    });
    await harness.run("setup", SETUP);

    await track(harness);

    const saved = harness.lastSaved();
    expect(saved).not.toHaveProperty("targeting");
    expect(saved?.workspace).toEqual(environment);
    expect(harness.requests(isSurveyRequest())).toEqual([]);
    expect(shownSurvey(harness)).toEqual(survey);
  });

  test("a saved environment state with no Targeting list shows its own surveys", async () => {
    const survey = fullSurvey();
    const harness = await createHarness();
    harness.serveTargeting({ surveys: [survey] });
    harness.start({ saved: makeSavedData({ workspace: makeWorkspaceState({ surveys: [survey] }) }) });
    await harness.run("setup", SETUP);

    await track(harness);

    expect(harness.requests(isSurveyRequest())).toEqual([]);
    expect(shownSurvey(harness)).toEqual(survey);
  });
});
