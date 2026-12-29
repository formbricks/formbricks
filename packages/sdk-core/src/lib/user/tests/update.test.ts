import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getSurveyExclusionReason } from "@/lib/common/utils";
import { mergeUserState } from "@/lib/user/update";
import { makeSurvey, makeUserState, makeWorkspaceState } from "@/tests/fixtures";
import type { TTargetingSurvey, TUserState, TWorkspaceState } from "@/types/config";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-03-31T12:00:00.000Z");
const SURVEY = "survey-1";

type TDisplay = { surveyId: string; createdAt: unknown };

const daysAgo = (days: number, surveyId = SURVEY): TDisplay => ({
  surveyId,
  createdAt: new Date(NOW.getTime() - days * DAY).toISOString(),
});

const user = (displays: TDisplay[]): TUserState =>
  makeUserState({ userId: "maria", displays: displays as never }) as unknown as TUserState;

/** One `/user` answer after the other, each merged into what the SDK then holds. */
const sync = (local: TDisplay[], ...answers: TDisplay[][]): TUserState =>
  answers.reduce((state, displays) => mergeUserState(state, user(displays)), user(local));

const exclusionOf = (state: TUserState, survey: Partial<TTargetingSurvey>) =>
  getSurveyExclusionReason(
    makeSurvey({ id: SURVEY, recontactDays: 0, segment: { id: "all", hasFilters: false }, ...survey }),
    makeWorkspaceState() as unknown as TWorkspaceState,
    { ...state, data: { ...state.data, segments: ["all"] } }
  );

const every30Days = { displayOption: "displayOnce", displayIntervalDays: 30 } as const;

// ADR 0128: the days count from the visitor's latest display, whichever side knows it.
describe("a survey shown at intervals, after a sync", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("seen on the phone 40 days ago and today on the laptop, before logging in there", () => {
    const merged = sync([daysAgo(0)], [daysAgo(40)]);

    expect(exclusionOf(merged, every30Days)).toBe("insideDisplayInterval");
    expect(merged.data.displays).toHaveLength(1);
  });

  test.each<{
    name: string;
    local: TDisplay[];
    answers: TDisplay[][];
    /** Of the survey itself, as a display limit counts them. */
    count: number;
    hidden: boolean;
  }>([
    {
      name: "several server displays, one newer local one",
      local: [daysAgo(1)],
      answers: [[daysAgo(40), daysAgo(80), daysAgo(120)]],
      count: 3,
      hidden: true,
    },
    {
      name: "a display both sides know, stamped by the server a little earlier",
      local: [daysAgo(1)],
      answers: [[daysAgo(1.0001)]],
      count: 1,
      hidden: true,
    },
    {
      name: "a second sync, the server still not knowing the local display",
      local: [daysAgo(0)],
      answers: [[daysAgo(40)], [daysAgo(40)]],
      count: 1,
      hidden: true,
    },
    {
      name: "a second sync, the server listing its displays newest first",
      local: [daysAgo(0)],
      answers: [
        [daysAgo(40), daysAgo(80)],
        [daysAgo(40), daysAgo(80)],
      ],
      count: 2,
      hidden: true,
    },
    {
      name: "a local display the server doesn't count yet, with an older one both know",
      local: [daysAgo(40), daysAgo(1)],
      answers: [[daysAgo(40)], [daysAgo(1), daysAgo(40)]],
      count: 2,
      hidden: true,
    },
    {
      name: "the server knows the newest display",
      local: [daysAgo(40)],
      answers: [[daysAgo(2), daysAgo(40)]],
      count: 2,
      hidden: true,
    },
    {
      name: "both sides know only old displays",
      local: [daysAgo(31)],
      answers: [[daysAgo(40)]],
      count: 1,
      hidden: false,
    },
    {
      name: "a newer local display of another survey",
      local: [daysAgo(0, "survey-2")],
      answers: [[daysAgo(40), daysAgo(50, "survey-2")]],
      count: 1,
      hidden: false,
    },
    {
      name: "a local display without a valid date",
      local: [{ surveyId: SURVEY, createdAt: "not a date" }],
      answers: [[daysAgo(2)]],
      count: 1,
      hidden: true,
    },
    {
      name: "a server display without a valid date",
      local: [daysAgo(2)],
      answers: [[{ surveyId: SURVEY, createdAt: null }]],
      count: 1,
      hidden: true,
    },
    {
      name: "dates held as Date objects, as in the session that showed the survey",
      local: [{ surveyId: SURVEY, createdAt: NOW }],
      answers: [[{ surveyId: SURVEY, createdAt: new Date(NOW.getTime() - 40 * DAY) }]],
      count: 1,
      hidden: true,
    },
    {
      name: "a local date minutes ahead, after the device clock was set right",
      local: [daysAgo(-0.01)],
      answers: [[daysAgo(40)]],
      count: 1,
      hidden: true,
    },
    {
      name: "a local date far ahead, from a wrong device clock: the server's date wins",
      local: [daysAgo(-20)],
      answers: [[daysAgo(40)]],
      count: 1,
      hidden: false,
    },
  ])("$name", ({ local, answers, count, hidden }) => {
    const merged = sync(local, ...answers);

    expect(exclusionOf(merged, every30Days)).toBe(hidden ? "insideDisplayInterval" : null);
    const showUpTo = (displayLimit: number) =>
      exclusionOf(merged, { displayOption: "displaySome", displayLimit });
    expect(showUpTo(count)).toBe("displayLimitReached");
    expect(showUpTo(count + 1)).toBeNull();
  });
});
