import {
  type FINISH_LATER_DURATIONS,
  type TFinishLater,
  ZFinishLater,
} from "@formbricks/types/surveys/finish-later";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** `browserClose` has an end too: some browsers restore their last session with its cookies (ADR 0120). */
const DURATION_MS: Record<(typeof FINISH_LATER_DURATIONS)[number], number> = {
  browserClose: DAY_MS,
  "24h": DAY_MS,
  "1w": 7 * DAY_MS,
  "1m": 30 * DAY_MS,
};

/** The setting as stored in a JSON column; null when nothing usable is stored, which is off. */
export const readFinishLater = (stored: unknown): TFinishLater | null =>
  ZFinishLater.safeParse(stored).data ?? null;

/** When a response last answered at `lastAnsweredAt` stops being in progress under this setting; null when off. */
export const getInProgressEnd = (
  finishLater: TFinishLater | null,
  lastAnsweredAt: Date | null
): Date | null =>
  finishLater?.enabled && lastAnsweredAt
    ? new Date(lastAnsweredAt.getTime() + DURATION_MS[finishLater.duration])
    : null;

/**
 * Whether a response is in progress (ADR 0120): the one place this is decided, and never stored. `finishLater`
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
