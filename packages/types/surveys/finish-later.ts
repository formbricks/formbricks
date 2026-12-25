import { z } from "zod";

/** How long a response stays in progress, counted from the respondent's last answer. */
export const FINISH_LATER_DURATIONS = ["browserClose", "24h", "1w", "1m"] as const;

/**
 * "Allow respondents to finish later" (`GLOSSARY.md`, "Finish later"), as it is stored on a distribution
 * and, for a Website & App survey, on the survey. Nothing stored means off.
 */
export const ZFinishLater = z.object({
  enabled: z.boolean(),
  duration: z.enum(FINISH_LATER_DURATIONS),
});

export type TFinishLater = z.infer<typeof ZFinishLater>;

/** What an editor shows while nothing is stored: off, and one week once it is switched on. */
export const FINISH_LATER_OFF: TFinishLater = { enabled: false, duration: "1w" };
