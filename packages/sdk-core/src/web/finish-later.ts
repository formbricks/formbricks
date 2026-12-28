import { getContinuedLanguage } from "@formbricks/i18n-utils/survey-language-match";
import { httpRequest } from "@/bridge/http";
import { startTimer } from "@/bridge/timers";
import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import {
  type TContinuation,
  fetchContinuation,
  findListed,
  getContinuedProps,
  getDuration,
  isTimeOver,
  refilterSurveys,
} from "@/lib/survey/finish-later";
import { getOpenSurveyIds, getShowSurveyId } from "@/lib/survey/show";
import type { TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import { type Result, err, ok } from "@/types/error";
import { sendWebMessage } from "@/web/host";

/**
 * Finish later on a website (ADR 0121, 0124, 0125). The browser keeps the key of the response in progress on each
 * survey in an entry of its own, which the web shell writes: in localStorage, or in a session cookie on the
 * customer's site for "When the browser closes". When the survey shows again, the key fetches the earlier
 * answers. The key goes nowhere else: never into a URL, an event or a log line.
 */

export const isFinishLaterOn = (surveyId: string): boolean => getDuration(surveyId) !== undefined;

/**
 * What the browser holds: survey ID → `<key>.<time of the last save in ms>.<the setting's time then>`. The shell
 * sends it before every message, since another tab can write or remove an entry at any moment.
 */
let entries = new Map<string, string>();

/** `inProgress.entries`. */
export const receiveInProgress = (values: Record<string, unknown>): void => {
  entries = new Map(Object.entries(values).map(([surveyId, value]) => [surveyId, String(value)]));
};

/** The entry without a survey ID: when a visitor last logged out in this browser, in any tab. */
const LAST_LOGOUT = "";

/** What a show needs later. Another tab can put a newer response's key in the entry meanwhile. */
interface TShow {
  /** The key of the response on screen. */
  key?: string;
  lastLogout?: string;
  /** This page's, which a continued response's own replace until a Restart. */
  hiddenFieldsRecord?: TSurveyProps["hiddenFieldsRecord"];
}
const shows = new Map<string, TShow>();
/** The show whose props were just built. It gets its ID as it goes to the shell, right after. */
let openingShow: TShow = {};

export const startShow = (showId: string): void => {
  shows.set(showId, openingShow);
};

interface THeld {
  key: string;
  savedAt: number;
  duration: string;
}

const getHeld = (surveyId: string): THeld | undefined => {
  const [, key, savedAt, duration] = /^(.+)\.(\d+)\.(\w+)$/.exec(entries.get(surveyId) ?? "") ?? [];
  return key ? { key, savedAt: Number(savedAt), duration } : undefined;
};

const isOver = ({ savedAt, duration }: THeld): boolean => isTimeOver(savedAt, duration);

/** A key whose time is still running, for a survey that has Finish later on. */
const getValid = (surveyId: string): THeld | undefined => {
  const held = getHeld(surveyId);
  return held && isFinishLaterOn(surveyId) && !isOver(held) ? held : undefined;
};

export const holdsKey = (surveyId: string): boolean => getValid(surveyId) !== undefined;

const write = (surveyId: string, held: THeld | null): void => {
  const value = held && `${held.key}.${held.savedAt.toString()}.${held.duration}`;
  if ((entries.get(surveyId) ?? null) === value) return;
  if (value === null) entries.delete(surveyId);
  else entries.set(surveyId, value);
  sendWebMessage({ type: "inProgress.save", surveyId, value, isSession: held?.duration === "browserClose" });
};

const drop = (surveyId: string): void => {
  write(surveyId, null);
  refilterSurveys();
};

/** Keeps the key where, and as long as, the survey's setting says now: not when it is off, or that end is over. */
const keep = (surveyId: string, key: string, savedAt: number): string | null => {
  const held = { key, savedAt, duration: getDuration(surveyId) ?? "" };
  const isKept = !isOver(held);
  write(surveyId, isKept ? held : null);
  refilterSurveys();
  return isKept ? key : null;
};

/** What a stored save leaves in the browser: the key it keeps for that response, or `null`. */
const recordSave = (surveyId: string, show: TShow, message: Record<string, unknown>): string | null => {
  const heldKey = getHeld(surveyId)?.key;
  // A key starts with its response's ID. A late save of an earlier response must not touch a newer one's key.
  const ownKey = heldKey?.startsWith(`${String(message.responseId)}.`) ? heldKey : undefined;
  if (message.finished === true) {
    if (ownKey) drop(surveyId);
    return null;
  }
  let key = ownKey;
  if (typeof message.continueKey === "string") {
    const validKey = getValid(surveyId)?.key;
    // Another response got here first, or the visitor logged out since the survey opened.
    if ((validKey && validKey !== show.key) || entries.get(LAST_LOGOUT) !== show.lastLogout) return null;
    key = message.continueKey;
    show.key = key;
  }
  if (!key) return null;
  return keep(surveyId, key, Date.now());
};

/** `survey.responseSaved`, for an open show or one that just closed. Always answered. */
export const handleResponseSaved = (showId: string, message: Record<string, unknown>): void => {
  // None after a logout or user switch, which forgets the shows.
  const surveyId = getShowSurveyId(showId);
  const show = shows.get(showId);
  const key = surveyId && show ? recordSave(surveyId, show, message) : null;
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
  for (const surveyId of entries.keys()) {
    if (surveyId === LAST_LOGOUT || openIds.includes(surveyId)) continue;
    const held = getHeld(surveyId);
    if (!held || isOver(held)) drop(surveyId);
    else if (findListed(surveyId)) keep(surveyId, held.key, held.savedAt);
  }
  // Also for a key another tab removed.
  refilterSurveys();
};

/**
 * Where the earlier answers travel on the fetched survey until it shows. A symbol, so they stay with this one
 * fetch, a copy of the survey keeps them, and JSON leaves them out.
 */
const CONTINUATION = Symbol("continuation");
type TContinuedSurvey = TWorkspaceStateSurvey & { [CONTINUATION]?: TContinuation & { key: string } };

/**
 * Fetches the earlier answers beside the survey (ADR 0124). When either fails, the survey is skipped until its
 * next trigger: an empty one would start a second response beside the first.
 */
export const fetchWithEarlierAnswers = async (
  surveyId: string,
  fetching: Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>>
): Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>> => {
  const held = getValid(surveyId);
  if (!held) return fetching;
  const [survey, continuation] = await Promise.all([
    fetching,
    fetchContinuation(surveyId, { key: held.key }),
  ]);
  if (!survey.ok) return survey;
  if (!continuation.ok) return err(continuation.error);
  const { continuation: found } = continuation.data;
  if (found) return ok({ ...survey.data, [CONTINUATION]: { ...found, key: held.key } });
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

/** The renderer props of Finish later: whether to ask for a key, and what the survey continues. */
export const getFinishLaterProps = (
  survey: TContinuedSurvey,
  hiddenFieldsRecord: TSurveyProps["hiddenFieldsRecord"]
): Partial<TSurveyProps> => {
  const continuation = survey[CONTINUATION];
  // Not when the response was finished, or the visitor logged out, since the fetch.
  const isContinued = continuation && getHeld(survey.id)?.key === continuation.key;
  openingShow = {
    key: isContinued ? continuation.key : undefined,
    lastLogout: entries.get(LAST_LOGOUT),
    hiddenFieldsRecord,
  };
  return {
    ...(isFinishLaterOn(survey.id) && { requestContinueKey: true }),
    ...(isContinued && getContinuedProps(continuation)),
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
 * Always answered. The key stays when the server could not end it, so the visitor can try again. A newer response
 * another tab started stays too.
 */
export const handleRestart = async (showId: string): Promise<void> => {
  const surveyId = getShowSurveyId(showId);
  const show = shows.get(showId);
  const key = show?.key;
  const isRestarted = !!surveyId && !!show && (!key || (await endKey(surveyId, key)));
  if (isRestarted) {
    show.key = undefined;
    if (key && getHeld(surveyId)?.key === key) drop(surveyId);
  }
  sendWebMessage({
    type: "survey.restarted",
    id: showId,
    isRestarted,
    ...(isRestarted && { hiddenFieldsRecord: show.hiddenFieldsRecord }),
  });
};

/** Logout and a user switch. */
export const forgetInProgress = (): void => {
  entries.clear();
  sendWebMessage({ type: "inProgress.clear" });
};
