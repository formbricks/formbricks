import { type TFinishLater, ZFinishLater } from "@formbricks/types/surveys/finish-later";
import { FINISH_LATER_DURATION_MS } from "@formbricks/types/surveys/finish-later-duration";
import type { TSurvey } from "@formbricks/types/surveys/types";

/** The setting as stored in a JSON column; null when nothing usable is stored, which is off. */
export const readFinishLater = (stored: unknown): TFinishLater | null =>
  ZFinishLater.safeParse(stored).data ?? null;

/**
 * Whether a survey link's page may keep and use a key (ADR 0124). The server asks before it looks for one, the
 * browser before it asks for one. Not on a single-use link, nor with offline support, which keeps its own copy.
 */
export const canLinkContinue = ({
  isFinishLaterOn,
  isPreview,
  singleUseId,
  offlineSupport,
}: {
  isFinishLaterOn: boolean;
  isPreview: boolean;
  singleUseId?: string;
  offlineSupport: boolean;
}): boolean => isFinishLaterOn && !isPreview && !singleUseId && !offlineSupport;

/** When a response last answered at `lastAnsweredAt` stops being in progress under this setting; null when off. */
export const getInProgressEnd = (
  finishLater: TFinishLater | null,
  lastAnsweredAt: Date | null
): Date | null =>
  finishLater?.enabled && lastAnsweredAt
    ? new Date(lastAnsweredAt.getTime() + FINISH_LATER_DURATION_MS[finishLater.duration])
    : null;

/** Whether a Website & App survey takes answers now. */
export const isAppSurveyOpenForResponses = (
  survey: Pick<TSurvey, "type" | "status"> & { archivedAt?: Date | null }
): boolean => survey.type === "app" && survey.status === "inProgress" && !survey.archivedAt;

/**
 * Whether a response is in progress (ADR 0125): the one place this is decided, and never stored. `finishLater`
 * is the setting as it is now, of the distribution or, for a Website & App survey, of the survey. `isOpen` says
 * whether the survey and its distribution take answers now. A survey invite's response follows the invite's
 * own rules instead (`decideSurveyInviteAccess` with the intent `open`).
 */
export const isResponseInProgress = ({
  response,
  finishLater,
  isOpen,
  now,
}: {
  response: { finished: boolean; lastAnsweredAt: Date | null };
  finishLater: TFinishLater | null;
  isOpen: boolean;
  now: Date;
}): boolean => {
  if (response.finished || !isOpen) return false;
  const end = getInProgressEnd(finishLater, response.lastAnsweredAt);
  return end !== null && now < end;
};
