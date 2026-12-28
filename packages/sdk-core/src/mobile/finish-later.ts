import type { TFinishLaterDuration } from "@formbricks/types/surveys/finish-later-duration";
import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import type { TExtensions } from "@/lib/common/extensions";
import {
  type TContinuation,
  fetchContinuation,
  getContinuedProps,
  getDuration,
  isTimeOver,
  passesSkippedRules,
  refilterSurveys,
} from "@/lib/survey/finish-later";
import { getOpenSurveyIds } from "@/lib/survey/show";
import type { THeldContinueKey, TWorkspaceStateSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import { type Result, err, ok } from "@/types/error";

/**
 * Finish later in a mobile app (ADR 0123), with only the messages the released SDKs already pass on. They can't
 * hand a new key back, so its secret is fetched before the survey opens. The survey sends it with the first save,
 * and with the response's ID it makes the key. The key is kept in the user's saved data: an app restart keeps it,
 * and a logout or user switch removes it. How long a response can be continued is the server's to decide.
 */

/** "When the browser closes" is for browsers: in an app the survey then has no Finish later. */
const keepsKeys = (surveyId: string): boolean => {
  const duration = getDuration(surveyId);
  return duration !== undefined && duration !== "browserClose";
};

const getKeys = (): Record<string, THeldContinueKey> => Config.getInstance().peek()?.user.continueKeys ?? {};

const getHeld = (surveyId: string): THeldContinueKey | undefined => getKeys()[surveyId];

const write = (surveyId: string, held: THeldContinueKey | null): void => {
  const config = Config.getInstance().get();
  const { [surveyId]: _previous, ...others } = getKeys();
  const continueKeys = held ? { ...others, [surveyId]: held } : others;
  Config.getInstance().update({ ...config, user: { ...config.user, continueKeys } });
  refilterSurveys();
};

/** Surveys closed since the app started. An unfinished one stays away until its next start (ADR 0121). */
const closedIds = new Set<string>();

const getSecret = (key: string): string => key.slice(key.indexOf(".") + 1);

/**
 * What a survey opens with. A symbol, so it stays with this one fetch, a copy of the survey keeps it, and JSON
 * leaves it out.
 */
const OPENS_WITH = Symbol("opensWith");
interface TOpensWith {
  secret: string;
  continuation: TContinuation | null;
}
type TOpeningSurvey = TWorkspaceStateSurvey & { [OPENS_WITH]?: TOpensWith };

/**
 * Asks for the earlier answers, or for a new key's secret, beside the survey. When that fails, a survey with
 * nothing to continue shows without Finish later. One with a key is skipped until its next trigger: an empty one
 * would start a second response beside the first.
 */
const fetchWithSecret = async (
  surveyId: string,
  fetching: Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>>
): Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>> => {
  if (!keepsKeys(surveyId)) return fetching;
  const key = getHeld(surveyId)?.key;
  const [survey, answer] = await Promise.all([
    fetching,
    fetchContinuation(surveyId, { key, requestSecret: true }),
  ]);
  if (!survey.ok) return survey;
  if (!answer.ok) return key ? err(answer.error) : survey;

  const { continuation } = answer.data;
  // Not after a logout or user switch since the call: the key is another user's.
  const isStillHeld = key !== undefined && getHeld(surveyId)?.key === key;
  if (continuation && !isStillHeld) return survey;
  if (!continuation && isStillHeld) write(surveyId, null);
  // A Restart goes on with the same secret: the ended response no longer has it.
  const secret = continuation && key ? getSecret(key) : answer.data.secret;
  return typeof secret === "string" && secret
    ? ok({ ...survey.data, [OPENS_WITH]: { secret, continuation } })
    : survey;
};

const extendSurveyProps = (props: TSurveyProps, survey: TOpeningSurvey): TSurveyProps => {
  // On screen again: an earlier close no longer counts.
  closedIds.delete(survey.id);
  const opensWith = survey[OPENS_WITH];
  if (!opensWith) return props;
  const { secret, continuation } = opensWith;
  // The SDKs don't report the answers given from here on, so the key's age counts from this opening.
  const held = continuation && getHeld(survey.id);
  if (held) write(survey.id, { ...held, savedAt: Date.now() });
  return {
    ...props,
    continueSecret: secret,
    ...(continuation && {
      ...getContinuedProps(continuation),
      restartHiddenFieldsRecord: props.hiddenFieldsRecord,
    }),
  };
};

/** A response was created, also the one after a Restart: from now on its key is the survey's. */
const keepKey = (surveyId: string, props: TSurveyProps, responseId: string | undefined): void => {
  if (!props.continueSecret || !responseId) return;
  write(surveyId, { key: `${responseId}.${props.continueSecret}`, savedAt: Date.now() });
};

/** A late finish of an earlier response must not touch a newer one's key. */
const dropFinished = (surveyId: string, responseId: string | undefined): void => {
  const held = getHeld(surveyId);
  if (held && (!responseId || held.key.startsWith(`${responseId}.`))) write(surveyId, null);
};

const recordClosed = (surveyId: string): void => {
  if (!keepsKeys(surveyId)) return;
  // Whether or not a key is held by now: the first save can still be on its way.
  closedIds.add(surveyId);
  const held = getHeld(surveyId);
  // The SDKs don't report later answers, and none was given after this.
  if (held) write(surveyId, { ...held, savedAt: Date.now() });
};

const LONGEST_DURATION: TFinishLaterDuration = "1m";

/**
 * Drops the keys that are surely over, so they don't pile up. The longest time there is counts for all: the SDKs
 * don't report later answers, so an answer can be newer than the key. One on screen is left alone.
 */
const dropOldKeys = (): void => {
  const openIds = getOpenSurveyIds();
  for (const [surveyId, { savedAt }] of Object.entries(getKeys())) {
    if (!openIds.includes(surveyId) && isTimeOver(savedAt, LONGEST_DURATION)) write(surveyId, null);
  }
  // A closed survey can show again once its time is over.
  refilterSurveys();
};

export const mobileExtensions: TExtensions = {
  onWorkspaceRefreshed: dropOldKeys,
  onActionTracked: dropOldKeys,
  onUserReset: () => {
    closedIds.clear();
  },
  onSurveyFetch: fetchWithSecret,
  getUnfinishedState: (surveyId) => {
    const held = keepsKeys(surveyId) ? getHeld(surveyId) : undefined;
    if (!held) return undefined;
    if (!closedIds.has(surveyId)) return "unfinished";
    // The close was the last chance to answer, so from then on the time is known.
    return isTimeOver(held.savedAt, getDuration(surveyId) ?? "") ? undefined : "closed";
  },
  passesShowConditions: passesSkippedRules,
  extendSurveyProps,
  onResponseCreated: keepKey,
  onResponseFinished: dropFinished,
  onSurveyClosed: recordClosed,
};
