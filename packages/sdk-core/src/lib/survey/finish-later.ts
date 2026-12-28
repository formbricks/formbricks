import { FINISH_LATER_DURATION_MS } from "@formbricks/types/surveys/finish-later-duration";
import { httpRequest } from "@/bridge/http";
import type { TSurveyProps } from "@/bridge/types";
import { Config } from "@/lib/common/config";
import { emitDebugSurveyEvent } from "@/lib/common/debug";
import { getExtensions } from "@/lib/common/extensions";
import { isRecord } from "@/lib/common/saved-data";
import { filterSurveys, getSurveyExclusionReason, isSampled } from "@/lib/common/utils";
import { getActiveState } from "@/lib/workspace/active-state";
import type { TTargetingSurvey } from "@/types/config";
import type { TDebugFetchError } from "@/types/debug";
import { type Result, err, ok } from "@/types/error";

/**
 * What Finish later (ADR 0119-0123) does alike on websites and in mobile apps. Where the key is kept, and how it
 * gets there, is each build's own: `web/finish-later.ts` and `mobile/finish-later.ts`. The key goes nowhere
 * else: never into a URL, an event or a log line.
 */

export const findListed = (surveyId: string): TTargetingSurvey | undefined =>
  Config.getInstance()
    .peek()
    ?.targeting?.data.surveys.find(({ id }) => id === surveyId);

/** The survey's Finish later time, `undefined` while it is off or not on the Targeting list. */
export const getDuration = (surveyId: string): string | undefined => {
  const finishLater = findListed(surveyId)?.finishLater;
  return finishLater?.enabled ? finishLater.duration : undefined;
};

/** A newer server can send a time this copy doesn't know, which then keeps no key. */
const DURATION_MS: Partial<Record<string, number>> = FINISH_LATER_DURATION_MS;

export const isTimeOver = (savedAt: number, duration: string): boolean => {
  const lengthMs = DURATION_MS[duration];
  return lengthMs === undefined || Date.now() >= savedAt + lengthMs;
};

/** Which surveys can show depends on the keys that are held. */
export const refilterSurveys = (): void => {
  const config = Config.getInstance().get();
  const filteredSurveys = filterSurveys(getActiveState(config), config.user);
  const toIds = (surveys: readonly { id: string }[]): string => surveys.map(({ id }) => id).join();
  if (toIds(filteredSurveys) !== toIds(config.filteredSurveys)) {
    Config.getInstance().update({ ...config, filteredSurveys });
  }
};

/** What the server gives back for a key: the earlier answers, and the Embedded Data the response has. */
export interface TContinuation {
  continuedResponse: Record<string, unknown>;
  embeddedData: Record<string, unknown>;
}

interface TContinuationAnswer {
  /** `null` when there is nothing to continue. */
  continuation: TContinuation | null;
  /** For the next response's key, when it was asked for and there is nothing to continue. */
  secret?: string;
}

/** The one call for the earlier answers. The key goes in the body. */
export const fetchContinuation = async (
  surveyId: string,
  input: { key?: string; requestSecret?: true }
): Promise<Result<TContinuationAnswer, TDebugFetchError>> => {
  const { appUrl, workspaceId } = Config.getInstance().get();
  const response = await httpRequest({
    method: "POST",
    url: `${appUrl}/api/v2/client/${workspaceId}/survey-continuations`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ surveyId, ...input }),
  });
  if (!response.ok) return err(response.error);
  if (response.status !== 200) return err(response.status);
  try {
    const { data } = JSON.parse(response.body) as { data?: Record<string, unknown> };
    if (data?.continuedResponse === null) {
      return ok({ continuation: null, ...(typeof data.secret === "string" && { secret: data.secret }) });
    }
    if (isRecord(data?.continuedResponse) && isRecord(data.embeddedData)) {
      const { continuedResponse, embeddedData } = data;
      return ok({ continuation: { continuedResponse, embeddedData } });
    }
  } catch {
    // Not JSON: an invalid answer, like one without the fields.
  }
  return err("invalidResponse");
};

const isEmbeddedValue = (value: unknown): boolean =>
  typeof value === "string" || typeof value === "number" || Array.isArray(value);

export const getContinuedProps = ({
  continuedResponse,
  embeddedData,
}: TContinuation): Pick<TSurveyProps, "continuedResponse" | "hiddenFieldsRecord"> => ({
  continuedResponse,
  // The response's own: the current values belong to another moment.
  hiddenFieldsRecord: Object.fromEntries(
    Object.entries(embeddedData).filter(([, value]) => isEmbeddedValue(value))
  ),
});

/** The survey the last trigger let through because it was unfinished. */
let letThroughId: string | null = null;

/**
 * A survey let through as unfinished can turn out to have nothing to continue: finished meanwhile, or its time
 * ran out. The rules it skipped at its trigger then count right before it shows.
 */
export const passesSkippedRules = (
  survey: TTargetingSurvey,
  action: string | undefined,
  stage: "trigger" | "beforeShow"
): boolean => {
  const isUnfinished = getExtensions().getUnfinishedState?.(survey.id) === "unfinished";
  if (stage === "trigger") {
    letThroughId = isUnfinished ? survey.id : null;
    return true;
  }
  if (letThroughId !== survey.id || isUnfinished) return true;

  const config = Config.getInstance().get();
  const exclusion = getSurveyExclusionReason(survey, getActiveState(config), config.user);
  if (!exclusion && isSampled(survey)) return true;
  emitDebugSurveyEvent({
    surveyId: survey.id,
    action,
    stage,
    ...(exclusion ? { outcome: "excluded", exclusion } : { outcome: "notSampled" }),
  });
  return false;
};
