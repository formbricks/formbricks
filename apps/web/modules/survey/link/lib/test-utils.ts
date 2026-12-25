import type { TSurveyMetadata, TSurveyRecaptcha } from "@formbricks/types/surveys/types";
import type { TLinkEntryDistribution } from "@/modules/survey/link/lib/link-entry";

type TSurveyLinkSource = {
  id: string;
  pin?: string | null;
  isVerifyEmailEnabled?: boolean;
  recaptcha?: unknown;
  metadata?: unknown;
  singleUse?: { enabled?: boolean } | null;
};

export const SURVEY_LINK_ID = "surveylink000000000000001";

/**
 * The Survey link the `distribution_survey_link` trigger keeps for a survey: active, with the survey's link
 * settings. For unit tests that mock the survey loader and need the distribution lookup to agree with it.
 */
export const surveyLinkOf = (survey: TSurveyLinkSource): TLinkEntryDistribution => ({
  id: SURVEY_LINK_ID,
  name: "Survey link",
  surveyId: survey.id,
  isSurveyLink: true,
  type: "link",
  status: "active",
  access: survey.singleUse?.enabled ? "invite_only" : "anyone",
  pin: survey.pin ?? null,
  isVerifyEmailEnabled: survey.isVerifyEmailEnabled ?? false,
  recaptcha: (survey.recaptcha ?? null) as TSurveyRecaptcha,
  finishLater: null,
  metadata: (survey.metadata ?? {}) as TSurveyMetadata,
  slug: null,
});
