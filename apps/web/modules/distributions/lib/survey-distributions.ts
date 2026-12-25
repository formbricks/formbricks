import type { TSurveyType } from "@formbricks/types/surveys/types";

/**
 * Only a link survey has distributions. An app survey reaches people through the SDK, so it has no
 * Distributions tab, and its distribution pages answer "not found".
 */
export const hasDistributions = (survey: { type: TSurveyType }): boolean => survey.type === "link";
