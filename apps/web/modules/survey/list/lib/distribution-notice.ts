import type { TFunction } from "i18next";
import type { TSurveyCopyResource } from "@/app/api/internal/surveys/[surveyId]/copies/serializers";

/**
 * Why a copied or duplicated link survey has only a Survey link (ENG-8355): a copy gets one new Survey
 * link with its source's Survey link settings, and the source's other distributions stay behind. `null`
 * when the source had only its Survey link.
 */
export const getDistributionCopyNotice = (copy: TSurveyCopyResource, t: TFunction): string | null =>
  copy.distributionNotice === "survey_link_only" ? t("workspace.surveys.distributions_not_copied") : null;

/**
 * Before a copy, in the copy dialog: the same notice, from the survey's first distributions (the Survey
 * link comes first). Says nothing while they load, or for an app survey, which has none.
 */
export const getCopySourceDistributionNotice = (
  distributions: ReadonlyArray<Readonly<{ isSurveyLink: boolean }>> | undefined,
  t: TFunction
): string | null =>
  distributions?.some((distribution) => !distribution.isSurveyLink)
    ? t("workspace.surveys.distributions_not_copied_preview")
    : null;
