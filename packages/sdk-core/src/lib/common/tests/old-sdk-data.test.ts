import { afterEach, describe, expect, test, vi } from "vitest";
import type { TOldSdkData } from "@/bridge/types";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSavedData,
  makeSettings,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
} from "@/tests/fixtures";
import { type THarness, createHarness, isEnvironmentRequest, isUserRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/*
 * SDK Core's side of the iOS/Android storage migration (spec section 4, ENG-7625): the shell hands the
 * Old SDK data over once, as `start.oldSdkData`, and SDK Core adopts it. Each test fails when the
 * adoption is taken out: without it the survey shows, no `/user` call goes out, or the history is gone.
 */

afterEach(() => {
  vi.useRealTimers();
});

const SETUP = { workspaceId: WORKSPACE_ID, appUrl: APP_URL };
const EPOCH = new Date(0).toISOString();
const ONCE = makeSurvey({ id: "survey-once", displayOption: "displayOnce" });

const startMigrated = async (
  oldSdkData: TOldSdkData,
  { surveys = [ONCE], recontactDays = 0 }: { surveys?: TWorkspaceStateSurvey[]; recontactDays?: number } = {}
): Promise<THarness> => {
  const harness = await createHarness();
  harness.serve({ workspace: makeWorkspaceState({ surveys, settings: makeSettings({ recontactDays }) }) });
  harness.start({ saved: null, oldSdkData });
  return harness;
};

const track = (harness: THarness) => harness.run("track", { code: "checkout" });

describe("adopting the Old SDK data", () => {
  test('a migrated "show once" survey stays hidden', async () => {
    const harness = await startMigrated({
      displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60 * 24 * 30) }],
    });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("the wait between surveys counts from the carried-over lastDisplayAt", async () => {
    const lastDisplayAt = inMinutes(-60 * 24 * 2);
    const harness = await startMigrated({ lastDisplayAt }, { surveys: [makeSurvey()], recontactDays: 3 });

    await harness.run("setup", SETUP);
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({ user: { data: { lastDisplayAt } } });
  });

  test("an anonymous user: no /user call, and the history is saved as the anonymous default", async () => {
    const displays = [{ surveyId: "survey-once", createdAt: "2026-05-01T10:00:00.000Z" }];
    const harness = await startMigrated({ displays, responses: ["survey-old"] });

    await harness.run("setup", SETUP);

    expect(harness.requests(isUserRequest)).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({
      workspaceId: WORKSPACE_ID,
      appUrl: APP_URL,
      user: makeUserState({ displays, responses: ["survey-old"] }),
    });
  });

  test("an identified user is synced with /user right away, during the first setup", async () => {
    const harness = await startMigrated({
      userId: "user-1",
      contactId: "contact-1",
      segments: ["segment-1"],
    });
    harness.serve({ user: makeUserState({ userId: "user-1", contactId: "contact-1" }, inMinutes(30)) });

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.requests(isUserRequest)).toHaveLength(1);
    // ENG-7620 #13: through the update queue, which always sends the (empty) attributes.
    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toEqual({
      userId: "user-1",
      attributes: {},
    });
    expect(harness.lastSaved()).toMatchObject({
      user: { data: { userId: "user-1", contactId: "contact-1" } },
    });
  });

  test("an identified user whose sync fails is kept, expired, so the next start syncs again", async () => {
    const harness = await startMigrated({ userId: "user-1", segments: ["segment-1"] });
    harness.route(isUserRequest, () => "network");

    expect(await harness.run("setup", SETUP)).toMatchObject({ ok: true });

    expect(harness.lastSaved()).toMatchObject({
      user: { expiresAt: EPOCH, data: { userId: "user-1", segments: ["segment-1"] } },
    });
  });

  test("a userId the setup names wins: a failed sync never saves the Old SDK user instead", async () => {
    const harness = await startMigrated({ userId: "user-1", segments: ["segment-1"] });
    harness.route(isUserRequest, () => "network");

    await harness.run("setup", { ...SETUP, userId: "user-2", attributes: {} });

    expect(JSON.parse(harness.requests(isUserRequest)[0].body ?? "")).toMatchObject({ userId: "user-2" });
    expect(harness.lastSaved()).toMatchObject({ user: makeUserState() });
  });

  test("the old workspace and expiry are dropped: setup fetches the workspace", async () => {
    const harness = await startMigrated({ userId: "user-1" });
    harness.serve({ user: makeUserState({ userId: "user-1" }, inMinutes(30)) });

    await harness.run("setup", SETUP);

    expect(harness.requests(isEnvironmentRequest)).toHaveLength(1);
  });

  test("values that don't fit the shape are skipped, and the rest still comes over", async () => {
    const harness = await startMigrated({
      segments: ["segment-1", 7],
      displays: [{ surveyId: "survey-once", createdAt: "not a date" }, { surveyId: 3 }, "x"],
      responses: "survey-old",
      lastDisplayAt: "yesterday",
      contactId: 12,
    } as unknown as TOldSdkData);

    await harness.run("setup", SETUP);
    await track(harness);

    // The broken display didn't come over, so the "show once" survey shows.
    expect(harness.shownSurveyIds()).toEqual(["survey-once"]);
    expect(harness.lastSaved()).toMatchObject({ user: makeUserState({ segments: ["segment-1"] }) });
    expect(harness.logs("warn").some((line) => line.includes("Old SDK data"))).toBe(true);
  });

  test("ignored when the shell also hands over saved data", async () => {
    const harness = await createHarness();
    harness.serve({ workspace: makeWorkspaceState({ surveys: [ONCE] }) });
    harness.start({
      saved: makeSavedData({ workspaceId: "another-workspace" }),
      oldSdkData: { displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60) }] },
    });

    await harness.run("setup", SETUP);
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-once"]);
  });
});

describe("the first setup after a migration", () => {
  test("keeps the Old SDK data for whatever workspace and app URL it names", async () => {
    const harness = await startMigrated({
      displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60) }],
    });

    await harness.run("setup", { workspaceId: "workspace-new", appUrl: "https://eu.formbricks.test" });
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({
      workspaceId: "workspace-new",
      appUrl: "https://eu.formbricks.test",
      user: { data: { displays: [{ surveyId: "survey-once" }] } },
    });
  });

  test("a later start with a different workspace resets the saved data", async () => {
    const first = await startMigrated({ displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60) }] });
    await first.run("setup", SETUP);
    const saved = first.messages("storage.save").at(-1)?.value ?? null;
    expect(JSON.parse(saved ?? "null")).toMatchObject({
      user: { data: { displays: [{ surveyId: "survey-once" }] } },
    });

    const next = await createHarness();
    next.serve({ workspace: makeWorkspaceState({ surveys: [ONCE] }) });
    next.start({ saved });
    await next.run("setup", { ...SETUP, workspaceId: "workspace-2" });
    await track(next);

    expect(next.messages("storage.remove")).toHaveLength(1);
    expect(next.shownSurveyIds()).toEqual(["survey-once"]);
    expect(next.lastSaved()).toMatchObject({ workspaceId: "workspace-2", user: makeUserState() });
  });

  test("a failed first setup keeps the Old SDK data for the next start", async () => {
    const harness = await startMigrated({
      displays: [{ surveyId: "survey-once", createdAt: inMinutes(-60) }],
    });
    harness.route(isEnvironmentRequest, () => "network");

    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "network_error" } });
    const saved = harness.messages("storage.save").at(-1)?.value ?? null;
    expect(JSON.parse(saved ?? "null")).toMatchObject({ status: { value: "error" } });

    // Once the 10-minute error state has passed, the next start still has the history.
    const next = await createHarness();
    await next.advance(11 * 60_000);
    next.serve({ workspace: makeWorkspaceState({ surveys: [ONCE] }) });
    next.start({ saved });
    expect(await next.run("setup", { ...SETUP, workspaceId: "workspace-new" })).toMatchObject({ ok: true });
    await track(next);

    expect(next.shownSurveyIds()).toEqual([]);
    expect(next.lastSaved()).toMatchObject({
      workspaceId: "workspace-new",
      user: { data: { displays: [{ surveyId: "survey-once" }] } },
    });
  });

  // The migration marker is written with the error state, so the shell never hands the Old SDK data over
  // again: a setup that dropped the user here would lose it for good.
  test.each([
    ["a setup", {}],
    ["a forced setup", { force: true }],
  ])("%s again in the same run, after a failed first setup, keeps the Old SDK user", async (_case, extra) => {
    const displays = [{ surveyId: "survey-once", createdAt: inMinutes(-60) }];
    const harness = await startMigrated({ userId: "user-1", contactId: "contact-1", displays });
    harness.route(isEnvironmentRequest, () => "network");
    expect(await harness.run("setup", SETUP)).toMatchObject({ error: { code: "network_error" } });

    harness.serve({
      workspace: makeWorkspaceState({ surveys: [ONCE] }),
      user: makeUserState({ userId: "user-1", contactId: "contact-1", displays }, inMinutes(30)),
    });
    expect(await harness.run("setup", { ...SETUP, ...extra })).toMatchObject({ ok: true });
    await track(harness);

    expect(harness.requests(isUserRequest)).toHaveLength(1);
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.lastSaved()).toMatchObject({
      workspaceId: WORKSPACE_ID,
      user: { data: { userId: "user-1", contactId: "contact-1", displays: [{ surveyId: "survey-once" }] } },
    });
  });
});
