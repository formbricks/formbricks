import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * A link survey's save from the survey editor (or the summary's status change) keeps the stored values of
 * the columns its Survey link owns. They are edited in the Link editor, which writes them back to the survey
 * (`updateDistributionLinkSettings`), and the `distribution_survey_link` trigger copies the survey's columns
 * onto the Survey link on every save: an editor tab opened before a Link editor change would otherwise undo
 * it. An app survey's save is left as it is: it keeps its own reCAPTCHA.
 */
export const keepSurveyLinkSettings = <TIncoming extends TSurvey>(
  incoming: TIncoming,
  stored: TSurvey | null
): TIncoming => {
  if (incoming.type !== "link" || !stored) return incoming;
  return {
    ...incoming,
    pin: stored.pin,
    isVerifyEmailEnabled: stored.isVerifyEmailEnabled,
    recaptcha: stored.recaptcha,
    metadata: stored.metadata,
    slug: stored.slug,
    singleUse: stored.singleUse,
  };
};
