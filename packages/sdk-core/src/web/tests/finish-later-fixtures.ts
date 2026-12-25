import { expect, vi } from "vitest";
import { APP_URL, WORKSPACE_ID, environmentBody, makeSurvey, makeTargetingList } from "@/tests/fixtures";
import { type THarness, type THttpReply, createHarness, isTargetingRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { DESKTOP, FRESH_STORAGE, PAGE, webMessages } from "@/web/tests/web-harness";

/** A visitor's browser with a Finish later survey, from one page load to the next. */

export const HOUR_MS = 60 * 60_000;
export const DAY_MS = 24 * HOUR_MS;
export const RESPONSE_ID = "response-1";
export const KEY = `${RESPONSE_ID}.secret`;

export const survey = (
  duration: string | null = "1w",
  overrides: Partial<TWorkspaceStateSurvey> = {}
): TWorkspaceStateSurvey =>
  makeSurvey({
    questions: [{ id: "q1" }],
    ...(duration && { finishLater: { enabled: true, duration } }),
    ...overrides,
  });

export const isContinueRequest = ({ method, url }: { method: string; url: string }): boolean =>
  method === "POST" && url === `${APP_URL}/api/v2/client/${WORKSPACE_ID}/survey-continuations`;

export const EARLIER = {
  continuedResponse: { id: RESPONSE_ID, data: { q1: "Earlier" }, ttc: {}, language: "de-DE" },
  embeddedData: { plan: "pro", broken: { nested: true } },
};
export const continueWith = (data: unknown): THttpReply => ({ status: 200, body: JSON.stringify({ data }) });

/** What a browser holds from one page load to the next. */
export interface TBrowser {
  saved?: string | null;
  inProgress?: Record<string, string>;
  /** sessionStorage, which a new visit starts without. */
  stored?: Partial<Record<string, string | null>>;
}

export const loadPage = async (
  surveys: TWorkspaceStateSurvey[],
  { saved = null, inProgress = {}, stored = {} }: TBrowser = {},
  {
    reply = continueWith(EARLIER),
    listed = {},
    debug = false,
  }: { reply?: THttpReply; listed?: object; debug?: boolean } = {}
): Promise<THarness> => {
  const harness = await createHarness({ build: "web" });
  harness.serveTargeting({ surveys });
  const list = makeTargetingList({ surveys });
  harness.route(isTargetingRequest, () => ({
    status: 200,
    body: environmentBody({ ...list, data: { ...list.data, ...listed } }),
  }));
  harness.route(isContinueRequest, () => reply);
  harness.start({ platform: "web-shell", saved, debug });
  harness.receive({
    type: "web.start",
    device: DESKTOP,
    page: PAGE,
    stored: { ...FRESH_STORAGE, ...stored },
    inProgress,
  });
  expect(await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL })).toMatchObject({
    ok: true,
  });
  await harness.run("checkPageUrl", { url: PAGE.url });
  return harness;
};

export const isRestartRequest = ({ method, url }: { method: string; url: string }): boolean =>
  method === "POST" && url === `${APP_URL}/api/v2/client/${WORKSPACE_ID}/survey-restarts`;

export const track = (harness: THarness) => harness.run("track", { code: "checkout" });

export const save = (
  harness: THarness,
  message: { responseId?: string; continueKey?: string; finished?: boolean } = {}
): void => {
  const id = harness.showIdOf("survey-1");
  harness.receive({ type: "survey.responseSaved", id, responseId: RESPONSE_ID, finished: false, ...message });
};

export const held = (harness: THarness): unknown =>
  (harness.lastSaved()?.user as { data?: { responsesInProgress?: unknown } } | undefined)?.data
    ?.responsesInProgress;

/** The cookies the shell was told to write, as survey ID → value (`null` for one removed). */
export const cookieWrites = (harness: THarness) =>
  webMessages(harness, "inProgress.cookie").map(({ surveyId, value }) => [surveyId, value]);

export const savedBy = (harness: THarness): string | null =>
  harness.messages("storage.save").at(-1)?.value ?? null;

/** A visitor who answered the first page of `survey-1` and left. */
export const leaveUnfinished = async (duration = "1w"): Promise<string | null> => {
  const harness = await loadPage([survey(duration)]);
  await track(harness);
  save(harness, { continueKey: KEY });
  return savedBy(harness);
};

/** The visitor's next page load, once the script's Targeting list is refreshed. */
export const comeBack = async (
  saved: string | null,
  surveys: TWorkspaceStateSurvey[],
  { afterMs = 2 * HOUR_MS, listed }: { afterMs?: number; listed?: object } = {}
): Promise<THarness> => {
  vi.setSystemTime(Date.now() + afterMs);
  return loadPage(surveys, { saved }, { listed });
};
