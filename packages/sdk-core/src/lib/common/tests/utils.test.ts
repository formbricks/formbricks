import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  type TUserStateJson,
  WORKSPACE_ID,
  inMinutes,
  makeSavedData,
  makeSettings,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  userBody,
} from "@/tests/fixtures";
import { createHarness, createSetUpHarness, isUserRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";

/*
 * Moved from packages/js-core/src/lib/common/tests/utils.test.ts: the targeting rules (`filterSurveys`,
 * `getSurveyExclusionReason`, `getStyling`), driven through the bridge. Each case starts SDK Core with a
 * saved state, tracks the survey's action and checks whether `survey.show` went out.
 *
 * Not moved: `diffInDays`, `wrapThrows`, `isNowExpired` and `getSecureRandom` have no behaviour of their
 * own at the bridge (the display roll is covered in widget.test.ts); `getDefaultLanguageCode` was dead
 * code; the URL rules, the click matcher, `getPageFont`, `getBrowserLanguageCodes` and `getIsDebug` are
 * web-only and move with the web shell (ENG-7734).
 */

afterEach(() => {
  vi.useRealTimers();
});

const SURVEY = "e3kxlpnzmdp84op9qzxl9olj";
const SEGMENT = "p6yrnz3s2tvoe5r0l28unq7k";
const daysAgo = (days: number): string => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
const shownOnce = [{ surveyId: SURVEY, createdAt: daysAgo(0) }];

const survey = (overrides: Partial<TWorkspaceStateSurvey>): TWorkspaceStateSurvey =>
  makeSurvey({ id: SURVEY, segment: { id: SEGMENT, hasFilters: false }, ...overrides });

/** Starts from a saved state, tracks the trigger, and returns what SDK Core did. */
const trackWith = async ({
  surveys,
  user,
  cooldownDays = 7,
  debug = false,
}: {
  surveys: TWorkspaceStateSurvey[];
  user: TUserStateJson;
  cooldownDays?: number;
  debug?: boolean;
}) => {
  const workspace = makeWorkspaceState({ surveys, settings: makeSettings({ recontactDays: cooldownDays }) });
  const harness = await createHarness();
  // Debug mode refreshes the saved state at setup; the server answers with the same state.
  harness.serve({ workspace, user });
  harness.start({ saved: makeSavedData({ workspace, user }), debug });
  await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
  await harness.run("track", { code: "checkout" });
  return harness;
};

const isShown = async (
  surveyOverrides: Partial<TWorkspaceStateSurvey>,
  user: Partial<TUserStateJson["data"]>,
  cooldownDays?: number
): Promise<boolean> => {
  const harness = await trackWith({
    surveys: [survey(surveyOverrides)],
    user: makeUserState({ userId: "user-abc", ...user }),
    cooldownDays,
  });
  return harness.shownSurveyIds().includes(SURVEY);
};

describe("which surveys a user can see", () => {
  test("an identified user in no segment sees nothing", async () => {
    expect(await isShown({}, { segments: [] })).toBe(false);
  });

  test("an anonymous user sees a displayOnce survey not shown yet", async () => {
    expect(await isShown({ displayOption: "displayOnce" }, { userId: null })).toBe(true);
  });

  test("an anonymous user doesn't see a survey whose segment has filters, in the current or the old saved shape", async () => {
    expect(await isShown({ segment: { id: SEGMENT, hasFilters: true } }, { userId: null })).toBe(false);
    // Older SDKs saved the whole segment; its `filters` array still counts.
    const legacySegment = {
      id: SEGMENT,
      filters: [{ type: "attribute" }],
    } as unknown as TWorkspaceStateSurvey["segment"];
    expect(await isShown({ segment: legacySegment }, { userId: null })).toBe(false);
    const legacyNoFilters = { id: SEGMENT, filters: [] } as unknown as TWorkspaceStateSurvey["segment"];
    expect(await isShown({ segment: legacyNoFilters }, { userId: null })).toBe(true);
  });

  // The interplay of server-computed membership with the local display rules (ENG-1275): a survey shows
  // only when membership, the display cap and the cooldowns all pass.
  test.each<{
    name: string;
    survey: Partial<TWorkspaceStateSurvey>;
    cooldownDays?: number;
    user: Partial<TUserStateJson["data"]>;
    shown: boolean;
  }>([
    { name: "in segment + respondMultiple → shown", survey: {}, user: { segments: [SEGMENT] }, shown: true },
    { name: "identified but not in segment → hidden", survey: {}, user: { segments: [] }, shown: false },
    {
      name: "in segment but displayOnce + already displayed → hidden",
      survey: { displayOption: "displayOnce", displayLimit: 1 },
      user: { segments: [SEGMENT], displays: shownOnce },
      shown: false,
    },
    {
      name: "in segment + displayOnce + never displayed → shown",
      survey: { displayOption: "displayOnce", displayLimit: 1 },
      user: { segments: [SEGMENT] },
      shown: true,
    },
    {
      name: "in segment but survey recontactDays not elapsed → hidden",
      survey: { recontactDays: 7 },
      user: { segments: [SEGMENT], lastDisplayAt: daysAgo(2) },
      shown: false,
    },
    {
      name: "in segment + survey recontactDays elapsed → shown",
      survey: { recontactDays: 7 },
      user: { segments: [SEGMENT], lastDisplayAt: daysAgo(10) },
      shown: true,
    },
    {
      name: "in segment but workspace cooldown not elapsed → hidden",
      survey: { recontactDays: null },
      cooldownDays: 7,
      user: { segments: [SEGMENT], lastDisplayAt: daysAgo(3) },
      shown: false,
    },
    {
      name: "in segment + workspace cooldown elapsed → shown",
      survey: { recontactDays: null },
      cooldownDays: 7,
      user: { segments: [SEGMENT], lastDisplayAt: daysAgo(8) },
      shown: true,
    },
    {
      name: "in segment + displayMultiple + already responded → hidden",
      survey: { displayOption: "displayMultiple" },
      user: { segments: [SEGMENT], responses: [SURVEY] },
      shown: false,
    },
    {
      name: "in segment + displayMultiple + no response → shown",
      survey: { displayOption: "displayMultiple" },
      user: { segments: [SEGMENT] },
      shown: true,
    },
    {
      name: "in segment + displaySome under limit → shown",
      survey: { displayOption: "displaySome", displayLimit: 2 },
      user: { segments: [SEGMENT], displays: shownOnce },
      shown: true,
    },
    {
      name: "in segment + displaySome at limit → hidden",
      survey: { displayOption: "displaySome", displayLimit: 2 },
      user: { segments: [SEGMENT], displays: [...shownOnce, { surveyId: SURVEY, createdAt: daysAgo(1) }] },
      shown: false,
    },
    {
      name: "in segment + displaySome without a limit → shown",
      survey: { displayOption: "displaySome", displayLimit: null },
      user: { segments: [SEGMENT], displays: [...shownOnce, ...shownOnce] },
      shown: true,
    },
    {
      name: "displaySome under limit but already responded → hidden",
      survey: { displayOption: "displaySome", displayLimit: 5 },
      user: { segments: [SEGMENT], responses: [SURVEY] },
      shown: false,
    },
    {
      name: "anonymous + segment with filters → hidden (needs identity)",
      survey: { segment: { id: SEGMENT, hasFilters: true } },
      user: { userId: null, segments: [] },
      shown: false,
    },
    {
      name: "anonymous + segment without filters → shown",
      survey: { segment: { id: SEGMENT, hasFilters: false } },
      user: { userId: null, segments: [] },
      shown: true,
    },
  ])("$name", async ({ survey: surveyOverrides, user, cooldownDays, shown }) => {
    expect(await isShown(surveyOverrides, user, cooldownDays)).toBe(shown);
  });

  test("a survey's own 0-day cooldown wins over the workspace's", async () => {
    const recent = { segments: [SEGMENT], lastDisplayAt: daysAgo(0) };

    expect(await isShown({ recontactDays: 0 }, recent, 7)).toBe(true);
    expect(await isShown({ recontactDays: null }, recent, 7)).toBe(false);
    expect(await isShown({ recontactDays: null }, recent, 0)).toBe(true);
  });
});

// ADR 0128: `displayOnce` with days shows again once that many full days passed since the visitor's latest
// display of this survey, and never after a response.
describe("a survey shown at intervals until they respond", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date("2026-03-31T12:00:00.000Z");
  const before = (milliseconds: number, surveyId = SURVEY) => ({
    surveyId,
    createdAt: new Date(NOW.getTime() - milliseconds).toISOString(),
  });
  const every30Days: Partial<TWorkspaceStateSurvey> = {
    displayOption: "displayOnce",
    displayIntervalDays: 30,
    recontactDays: 0,
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  test.each<{
    name: string;
    survey?: Partial<TWorkspaceStateSurvey>;
    user: Partial<TUserStateJson["data"]>;
    shown: boolean;
  }>([
    { name: "never displayed → shown", user: {}, shown: true },
    { name: "displayed 29 days ago → hidden", user: { displays: [before(29 * DAY)] }, shown: false },
    {
      name: "displayed a minute short of 30 full days ago → hidden",
      user: { displays: [before(30 * DAY - 60_000)] },
      shown: false,
    },
    { name: "displayed 30 days ago → shown", user: { displays: [before(30 * DAY)] }, shown: true },
    {
      name: "responded 400 days ago → hidden",
      user: { displays: [before(400 * DAY)], responses: [SURVEY] },
      shown: false,
    },
    {
      name: "the latest display counts, not the last in the list → hidden",
      user: { displays: [before(2 * DAY), before(90 * DAY)] },
      shown: false,
    },
    {
      name: "every display is old, in any order → shown",
      user: { displays: [before(31 * DAY), before(90 * DAY)] },
      shown: true,
    },
    {
      name: "another survey's display doesn't count → shown",
      user: { displays: [before(40 * DAY), before(DAY, "another-survey")] },
      shown: true,
    },
    {
      name: "the Cooldown Period still applies → hidden",
      survey: { recontactDays: 7 },
      user: { displays: [before(40 * DAY)], lastDisplayAt: before(2 * DAY).createdAt },
      shown: false,
    },
    {
      name: "the segment still applies → hidden",
      survey: { segment: { id: SEGMENT, hasFilters: true } },
      user: { displays: [before(40 * DAY)] },
      shown: false,
    },
    {
      name: "days without displayOnce mean nothing → shown",
      survey: { displayOption: "displayMultiple" },
      user: { displays: [before(DAY)] },
      shown: true,
    },
    ...[null, undefined].map((displayIntervalDays) => ({
      name: `displayOnce with ${String(displayIntervalDays)} days shows only once → hidden`,
      survey: { displayIntervalDays },
      user: { displays: [before(400 * DAY)] },
      shown: false,
    })),
  ])("$name", async ({ survey: surveyOverrides, user, shown }) => {
    expect(await isShown({ ...every30Days, ...surveyOverrides }, { userId: null, ...user })).toBe(shown);
  });

  test("a display that a sync brings from the contact's other device counts", async () => {
    const workspace = makeWorkspaceState({ surveys: [survey(every30Days)] });
    const user = { userId: "user-1", segments: [SEGMENT], displays: [before(40 * DAY)] };
    const harness = await createSetUpHarness({
      workspace,
      user: makeUserState(user, inMinutes(60)),
      setupArgs: { userId: "user-1" },
    });
    harness.serve({
      workspace,
      user: makeUserState({ ...user, displays: [before(DAY), before(40 * DAY)] }, inMinutes(60)),
    });

    await harness.run("setAttributes", { attributes: { plan: "pro" } });
    await harness.advance(1_000);
    await harness.run("track", { code: "checkout" });

    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("a display from before logging in counts, though the server only knows an older one", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [survey(every30Days)] }),
    });
    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf(SURVEY) });
    harness.receive({ type: "survey.closed", id: harness.showIdOf(SURVEY) });
    await harness.settle();
    const contact = { userId: "user-1", segments: [SEGMENT], displays: [before(40 * DAY)] };
    harness.route(isUserRequest, () => ({
      status: 200,
      body: userBody(makeUserState(contact, inMinutes(60))),
    }));

    await harness.run("setUserId", { userId: "user-1" });
    await harness.run("track", { code: "checkout" });
    // The next sync answers the same, and the date must not get lost then either.
    await harness.run("setAttributes", { attributes: { plan: "pro" } });
    await harness.run("track", { code: "checkout" });

    expect(harness.requests(isUserRequest)).toHaveLength(2);
    expect(harness.shownSurveyIds()).toEqual([SURVEY]);
  });
});

describe("why a survey was left out (debug mode)", () => {
  test.each<[string, Partial<TWorkspaceStateSurvey>, Partial<TUserStateJson["data"]>, string]>([
    ["shown once already", { displayOption: "displayOnce" }, { displays: shownOnce }, "alreadyDisplayed"],
    [
      "shown within its days",
      { displayOption: "displayOnce", displayIntervalDays: 30 },
      { displays: shownOnce },
      "insideDisplayInterval",
    ],
    [
      "answered, though its days passed",
      { displayOption: "displayOnce", displayIntervalDays: 30 },
      { displays: [{ surveyId: SURVEY, createdAt: daysAgo(40) }], responses: [SURVEY] },
      "alreadyResponded",
    ],
    ["already answered", { displayOption: "displayMultiple" }, { responses: [SURVEY] }, "alreadyResponded"],
    [
      "shown as often as allowed",
      { displayOption: "displaySome", displayLimit: 1 },
      { displays: shownOnce },
      "displayLimitReached",
    ],
    ["inside the cooldown", { recontactDays: 3 }, { lastDisplayAt: daysAgo(1) }, "cooldown"],
    [
      "an anonymous visitor and a segment with filters",
      { segment: { id: SEGMENT, hasFilters: true } },
      {},
      "segment",
    ],
    ["a contact outside the segment", {}, { userId: "user-abc", segments: [] }, "segment"],
  ])("excluded by %s", async (_case, surveyOverrides, user, exclusion) => {
    const harness = await trackWith({
      surveys: [survey(surveyOverrides), survey({ id: "other-trigger", triggers: [] })],
      user: makeUserState(user),
      debug: true,
    });

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.events("formbricks_debug")).toEqual([
      {
        type: "survey",
        at: expect.any(Number),
        surveyId: SURVEY,
        action: "checkout",
        stage: "trigger",
        outcome: "excluded",
        exclusion,
      },
    ]);
  });
});

describe("the styling the renderer gets", () => {
  const workspaceStyling = { allowStyleOverwrite: true, brandColor: { light: "#000000" } };
  const surveyStyling = { overwriteThemeStyling: true, brandColor: { light: "#ff0000" } };

  const stylingFor = async (allowStyleOverwrite: boolean, overwriteThemeStyling: boolean) => {
    const surveys = [survey({ styling: { ...surveyStyling, overwriteThemeStyling } })];
    const workspace = makeWorkspaceState({
      surveys,
      settings: makeSettings({ styling: { ...workspaceStyling, allowStyleOverwrite } }),
    });
    const harness = await createHarness();
    harness.start({ saved: makeSavedData({ workspace }) });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("track", { code: "checkout" });
    return harness.messages("survey.show")[0].props.styling;
  };

  test("the workspace's when it doesn't allow overrides", async () => {
    expect(await stylingFor(false, true)).toEqual({ ...workspaceStyling, allowStyleOverwrite: false });
  });

  test("the workspace's when the survey doesn't override it", async () => {
    expect(await stylingFor(true, false)).toEqual(workspaceStyling);
  });

  test("the survey's when the workspace allows it and the survey overrides it", async () => {
    expect(await stylingFor(true, true)).toEqual(surveyStyling);
  });
});
