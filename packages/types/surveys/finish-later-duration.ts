/**
 * The times Finish later offers, for how long a response stays in progress, counted from the respondent's last
 * answer. Without zod, since the website script counts with them too.
 */
export const FINISH_LATER_DURATIONS = ["browserClose", "24h", "1w", "1m"] as const;

export type TFinishLaterDuration = (typeof FINISH_LATER_DURATIONS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** `browserClose` has an end too: some browsers restore their last session with its cookies (ADR 0120). */
export const FINISH_LATER_DURATION_MS: Record<TFinishLaterDuration, number> = {
  browserClose: DAY_MS,
  "24h": DAY_MS,
  "1w": 7 * DAY_MS,
  "1m": 30 * DAY_MS,
};
