import { getContinuedLanguage } from "@formbricks/i18n-utils/survey-language-match";
import { httpRequest } from "@/bridge/http";
import { startTimer } from "@/bridge/timers";
import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import { filterSurveys, isNowExpired } from "@/lib/common/utils";
import { getOpenSurveyIds, getShowSurveyId } from "@/lib/survey/show";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TResponseInProgress, TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import { type Result, err, ok } from "@/types/error";
import { sendWebMessage } from "@/web/host";

/**
 * Finish later on a website (ADR 0119-0121). The browser keeps the key of the response in progress on each
 * survey: with the user's data, or in a session cookie on the customer's site for "When the browser closes",
 * which the web shell writes. When the survey shows again, the key fetches the earlier answers. The key goes
 * nowhere else: never into a URL, an event or a log line.
 */

const DAY_MS = 24 * 60 * 60_000;

/** As the server has them (`apps/web/modules/finish-later/lib/in-progress.ts`). */
const DURATION_MS: Partial<Record<string, number>> = {
  browserClose: DAY_MS,
  "24h": DAY_MS,
  "1w": 7 * DAY_MS,
  "1m": 30 * DAY_MS,
};

const findListed = (surveyId: string) =>
  Config.getInstance()
    .peek()
    ?.targeting?.data.surveys.find(({ id }) => id === surveyId);

/** The survey's Finish later time, `undefined` while it is off or not on the Targeting list. */
const getDuration = (surveyId: string): string | undefined => {
  const finishLater = findListed(surveyId)?.finishLater;
  return finishLater?.enabled ? finishLater.duration : undefined;
};

export const isFinishLaterOn = (surveyId: string): boolean => getDuration(surveyId) !== undefined;

/** The session cookies' entries, as the shell read them at start and as written since. */
const cookies = new Map<string, TResponseInProgress>();

const toEntry = (
  surveyId: string,
  key: string,
  lastAnsweredAt: number,
  lengthMs: number
): TResponseInProgress => ({
  surveyId,
  key,
  lastAnsweredAt: new Date(lastAnsweredAt).toISOString(),
  expiresAt: new Date(lastAnsweredAt + lengthMs).toISOString(),
});

/** `web.start`: a cookie holds `<key>.<time of the last save in ms>`. */
export const receiveInProgressCookies = (values: Record<string, unknown>): void => {
  for (const [surveyId, value] of Object.entries(values)) {
    const [, key, savedAt] = /^(.+)\.(\d+)$/.exec(String(value)) ?? [];
    if (key) cookies.set(surveyId, toEntry(surveyId, key, Number(savedAt), DAY_MS));
  }
};

const getSaved = (): TResponseInProgress[] =>
  Config.getInstance().peek()?.user.data.responsesInProgress ?? [];

const getHeld = (surveyId: string): TResponseInProgress | undefined =>
  cookies.get(surveyId) ?? getSaved().find((entry) => entry.surveyId === surveyId);

/** A key whose time is still running, for a survey that has Finish later on. */
const getValid = (surveyId: string): TResponseInProgress | undefined => {
  const held = getHeld(surveyId);
  return held && isFinishLaterOn(surveyId) && !isNowExpired(new Date(held.expiresAt)) ? held : undefined;
};

export const holdsKey = (surveyId: string): boolean => getValid(surveyId) !== undefined;

const isSame = (before: TResponseInProgress | undefined, after: TResponseInProgress | null): boolean =>
  before?.key === after?.key &&
  before?.lastAnsweredAt === after?.lastAnsweredAt &&
  before?.expiresAt === after?.expiresAt;

const writeSaved = (surveyId: string, entry: TResponseInProgress | null): void => {
  const saved = getSaved();
  const others = saved.filter((other) => other.surveyId !== surveyId);
  const before = saved.find((other) => other.surveyId === surveyId);
  if (isSame(before, entry)) return;
  const config = Config.getInstance();
  const { user } = config.get();
  config.update({
    ...config.get(),
    user: { ...user, data: { ...user.data, responsesInProgress: entry ? [...others, entry] : others } },
  });
};

const writeCookie = (surveyId: string, entry: TResponseInProgress | null): void => {
  if (isSame(cookies.get(surveyId), entry)) return;
  if (entry) cookies.set(surveyId, entry);
  else cookies.delete(surveyId);
  const value = entry && `${entry.key}.${new Date(entry.lastAnsweredAt).getTime().toString()}`;
  sendWebMessage({ type: "inProgress.cookie", surveyId, value });
};

/** Which surveys can show depends on the keys this browser holds. */
const refilterSurveys = (): void => {
  const config = Config.getInstance().get();
  const filteredSurveys = filterSurveys(getActiveState(config), config.user);
  const toIds = (surveys: readonly { id: string }[]): string => surveys.map(({ id }) => id).join();
  if (toIds(filteredSurveys) !== toIds(config.filteredSurveys)) {
    Config.getInstance().update({ ...config, filteredSurveys });
  }
};

const drop = (surveyId: string): void => {
  writeSaved(surveyId, null);
  writeCookie(surveyId, null);
  refilterSurveys();
};

/** Keeps the key where, and as long as, the survey's setting says now: not when it is off, or that end is over. */
const keep = (surveyId: string, key: string, lastAnsweredAt: number): string | null => {
  const duration = getDuration(surveyId);
  const lengthMs = DURATION_MS[duration ?? ""];
  const isOver = lengthMs === undefined || Date.now() >= lastAnsweredAt + lengthMs;
  const entry = isOver ? null : toEntry(surveyId, key, lastAnsweredAt, lengthMs);
  const isCookie = duration === "browserClose";
  writeSaved(surveyId, isCookie ? null : entry);
  writeCookie(surveyId, isCookie ? entry : null);
  refilterSurveys();
  return entry && key;
};

/** What a stored save leaves in the browser: the key it keeps for that response, or `null`. */
const recordSave = (surveyId: string, message: Record<string, unknown>): string | null => {
  const heldKey = getHeld(surveyId)?.key;
  // A key starts with its response's ID. A late save of an earlier response must not touch a newer one's key.
  const ownKey = heldKey?.startsWith(`${String(message.responseId)}.`) ? heldKey : undefined;
  if (message.finished === true) {
    if (ownKey) drop(surveyId);
    return null;
  }
  const key = typeof message.continueKey === "string" ? message.continueKey : ownKey;
  return key ? keep(surveyId, key, Date.now()) : null;
};

/** `survey.responseSaved`, for an open show or one that just closed. Always answered. */
export const handleResponseSaved = (showId: string, message: Record<string, unknown>): void => {
  // None after a logout or user switch, which forgets the shows.
  const surveyId = getShowSurveyId(showId);
  const key = surveyId ? recordSave(surveyId, message) : null;
  sendWebMessage({ type: "survey.keyKept", id: showId, key });
};

/**
 * After setup, every refresh of the Targeting list and every tracked action: a key whose time ran out goes,
 * and a time the creator changed counts from the last save. A survey that left the list, a paused one say, can
 * come back: its key stays until its end. One on screen is left alone, since its next save settles it.
 */
export const reconcileInProgress = (): void => {
  if (!Config.getInstance().peek()?.targeting) return;
  const openIds = getOpenSurveyIds();
  for (const { surveyId, key, lastAnsweredAt, expiresAt } of [...getSaved(), ...cookies.values()]) {
    if (openIds.includes(surveyId)) continue;
    if (isNowExpired(new Date(expiresAt))) drop(surveyId);
    else if (findListed(surveyId)) keep(surveyId, key, new Date(lastAnsweredAt).getTime());
  }
};

/** What the server gives back for a key: the earlier answers, and the Embedded Data the response has. */
interface TContinuation {
  key: string;
  continuedResponse: unknown;
  embeddedData: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The one call for the earlier answers; `null` when there is nothing to continue. The key goes in the body. */
const fetchContinuation = async (
  surveyId: string,
  key: string
): Promise<Result<TContinuation | null, TDebugFetchError>> => {
  const { appUrl, workspaceId } = Config.getInstance().get();
  const response = await httpRequest({
    method: "POST",
    url: `${appUrl}/api/v2/client/${workspaceId}/survey-continuations`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ surveyId, key }),
  });
  if (!response.ok) return err(response.error);
  if (response.status !== 200) return err(response.status);
  try {
    const { data } = JSON.parse(response.body) as { data?: Record<string, unknown> };
    if (data?.continuedResponse === null) return ok(null);
    if (isRecord(data?.continuedResponse) && isRecord(data.embeddedData)) {
      return ok({ key, continuedResponse: data.continuedResponse, embeddedData: data.embeddedData });
    }
  } catch {
    // Not JSON: an invalid answer, like one without the fields.
  }
  return err("invalidResponse");
};

/**
 * Where the earlier answers travel on the fetched survey until it shows. A symbol, so they stay with this one
 * fetch, a copy of the survey keeps them, and JSON leaves them out.
 */
const CONTINUATION = Symbol("continuation");
type TContinuedSurvey = TWorkspaceStateSurvey & { [CONTINUATION]?: TContinuation };

/**
 * Fetches the earlier answers beside the survey (ADR 0119). When either fails, the survey is skipped until its
 * next trigger: an empty one would start a second response beside the first.
 */
export const fetchWithEarlierAnswers = async (
  surveyId: string,
  fetching: Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>>
): Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>> => {
  const held = getValid(surveyId);
  if (!held) return fetching;
  const [survey, continuation] = await Promise.all([fetching, fetchContinuation(surveyId, held.key)]);
  if (!survey.ok) return survey;
  if (!continuation.ok) return err(continuation.error);
  if (continuation.data) return ok({ ...survey.data, [CONTINUATION]: continuation.data });
  if (getHeld(surveyId)?.key === held.key) drop(surveyId);
  return survey;
};

/** The language the renderer opens the survey in: the continued response's own, else `languageCode`. */
export const getShownLanguage = (survey: TContinuedSurvey, languageCode: string): string => {
  const { language } = (survey[CONTINUATION]?.continuedResponse ?? {}) as { language?: unknown };
  return typeof language === "string"
    ? getContinuedLanguage(survey.languages, language, languageCode)
    : languageCode;
};

const isEmbeddedValue = (value: unknown): boolean =>
  typeof value === "string" || typeof value === "number" || Array.isArray(value);

/** This page's hidden fields of each survey shown, which a continued response's own replace until a Restart. */
const pageHiddenFields = new Map<string, TSurveyProps["hiddenFieldsRecord"]>();

/** The renderer props of Finish later: whether to ask for a key, and what the survey continues. */
export const getFinishLaterProps = (
  survey: TContinuedSurvey,
  hiddenFieldsRecord: TSurveyProps["hiddenFieldsRecord"]
): Partial<TSurveyProps> => {
  const continuation = survey[CONTINUATION];
  pageHiddenFields.set(survey.id, hiddenFieldsRecord);
  return {
    ...(isFinishLaterOn(survey.id) && { requestContinueKey: true }),
    // Not when the response was finished, or the visitor logged out, since the fetch.
    ...(continuation &&
      getHeld(survey.id)?.key === continuation.key && {
        continuedResponse: continuation.continuedResponse,
        // The response's own: this page's values belong to another moment.
        hiddenFieldsRecord: Object.fromEntries(
          Object.entries(continuation.embeddedData).filter(([, value]) => isEmbeddedValue(value))
        ),
      }),
  };
};

const RESTART_RETRY_MS = 1_000;

/** Ends the key on the server, so the answers can't be opened with it again. Repeated once, like a page load. */
const endKey = async (surveyId: string, key: string, retries = 1): Promise<boolean> => {
  const { appUrl, workspaceId } = Config.getInstance().get();
  const response = await httpRequest({
    method: "POST",
    url: `${appUrl}/api/v2/client/${workspaceId}/survey-restarts`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ surveyId, key }),
  });
  if (response.ok && response.status < 500) return response.status === 200;
  if (retries === 0) return false;
  await new Promise<void>((resolve) => {
    startTimer(resolve, RESTART_RETRY_MS);
  });
  return endKey(surveyId, key, retries - 1);
};

/**
 * `survey.restart` (ADR 0122): the response stays as a partial one, and the next answer creates a new one.
 * Always answered. The key stays when the server could not end it, so the visitor can try again.
 */
export const handleRestart = async (showId: string): Promise<void> => {
  const surveyId = getShowSurveyId(showId);
  const key = surveyId && getHeld(surveyId)?.key;
  const isRestarted = !!surveyId && (!key || (await endKey(surveyId, key)));
  if (isRestarted && key && getHeld(surveyId)?.key === key) drop(surveyId);
  sendWebMessage({
    type: "survey.restarted",
    id: showId,
    isRestarted,
    ...(isRestarted && { hiddenFieldsRecord: pageHiddenFields.get(surveyId) }),
  });
};

/** Logout and a user switch: the saved keys went with the user's data, the cookies go here. */
export const forgetInProgressCookies = (): void => {
  cookies.clear();
  sendWebMessage({ type: "inProgress.clear" });
};
