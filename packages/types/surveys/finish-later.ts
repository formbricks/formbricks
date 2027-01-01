import { z } from "zod";
import { FINISH_LATER_DURATIONS } from "./finish-later-duration";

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
