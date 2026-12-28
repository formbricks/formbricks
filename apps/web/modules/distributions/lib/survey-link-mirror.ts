import type { TSurvey } from "@formbricks/types/surveys/types";

/** The survey columns a link survey's Survey link owns. */
const SURVEY_LINK_COLUMNS = [
  "pin",
  "isVerifyEmailEnabled",
  "recaptcha",
  "metadata",
  "slug",
  "singleUse",
] as const satisfies readonly (keyof TSurvey)[];

type TSurveyLinkColumn = (typeof SURVEY_LINK_COLUMNS)[number];

/**
 * A link survey's save from the survey editor (or the summary's status change) keeps the stored values of
 * the columns its Survey link owns. They are edited in the Link editor, which writes them back to the survey
 * (`updateDistributionLinkSettings`), and the `distribution_survey_link` trigger copies the survey's columns
 * onto the Survey link whenever a save writes them: an editor tab opened before a Link editor change would
 * otherwise undo it. An app survey's save is left as it is: it keeps its own reCAPTCHA.
 *
 * These values are only for the save's checks. The write leaves the columns out
 * (`withoutSurveyLinkSettings`), or a Link save between this read and the write would be undone.
 */
export const keepSurveyLinkSettings = (incoming: TSurvey, stored: TSurvey): TSurvey => {
  if (incoming.type !== "link") return incoming;
  const kept = Object.fromEntries(SURVEY_LINK_COLUMNS.map((column) => [column, stored[column]]));
  return { ...incoming, ...(kept as Pick<TSurvey, TSurveyLinkColumn>) };
};

/** A save's columns without the ones its Survey link owns; all of them for an app survey. */
export const withoutSurveyLinkSettings = <TColumns extends Partial<Record<TSurveyLinkColumn, unknown>>>(
  type: TSurvey["type"],
  columns: TColumns
): Partial<TColumns> => {
  if (type !== "link") return columns;
  const written: Partial<TColumns> = { ...columns };
  for (const column of SURVEY_LINK_COLUMNS) delete written[column];
  return written;
};
