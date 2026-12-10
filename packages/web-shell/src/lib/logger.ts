import type { TLogLevel } from "@formbricks/sdk-core/web";

// Most severe first: a level lets through itself and everything before it.
const LEVELS: readonly TLogLevel[] = ["error", "warn", "info", "debug"];

let threshold: TLogLevel = "error";

/** The level SDK Core gets in `start.logLevel`; the shell's own lines follow it too. */
export const setLogLevel = (level: TLogLevel): void => {
  threshold = level;
};

/** Writes a line to the console in the old JS Core's format, if the level lets it through. */
export const log = (level: TLogLevel, message: string): void => {
  if (LEVELS.indexOf(level) > LEVELS.indexOf(threshold)) return;
  const line = `🧱 Formbricks - ${new Date().toISOString()} [${level.toUpperCase()}] - ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else if (level === "info") console.info(line);
  else console.log(line);
};
