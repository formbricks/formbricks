import "server-only";
import type { DistributionZodType } from "@formbricks/api-v3-schemas";
import { ZFinishLater } from "@formbricks/types/surveys/finish-later";
import { ZSurveyRecaptcha } from "@formbricks/types/surveys/types";
import { getPublicDomain } from "@/lib/getPublicUrl";
import type { TDistributionRecord } from "@/modules/distributions/lib/service";
import { readDistributionShareCard } from "@/modules/distributions/lib/share-card";
import type { TDistributionStats } from "@/modules/distributions/lib/stats-math";
import { getDistributionLinkId, getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";

/**
 * A distribution as the API returns it (`Distribution`). The PIN never leaves the server: `hasPin` says
 * whether one is set. Read-only callers get the link too (spec US 8: they copy and share it).
 */
export const toV3DistributionResource = (
  distribution: TDistributionRecord,
  { defaultLanguage, stats }: { defaultLanguage: string; stats: TDistributionStats }
): DistributionZodType => {
  const recaptcha = ZSurveyRecaptcha.safeParse(distribution.recaptcha);
  const finishLater = ZFinishLater.safeParse(distribution.finishLater);
  return {
    id: distribution.id,
    surveyId: distribution.surveyId,
    name: distribution.name,
    type: distribution.type,
    status: distribution.status,
    isSurveyLink: distribution.isSurveyLink,
    link: getSurveyLinkUrl(getPublicDomain(), getDistributionLinkId(distribution)),
    access: distribution.access,
    hasPin: Boolean(distribution.pin),
    isVerifyEmailEnabled: distribution.isVerifyEmailEnabled,
    recaptcha: recaptcha.success && recaptcha.data ? recaptcha.data : null,
    finishLater: finishLater.success ? finishLater.data : null,
    shareCard: readDistributionShareCard(distribution.metadata, defaultLanguage),
    slug: distribution.slug,
    stats,
    createdAt: distribution.createdAt.toISOString(),
    updatedAt: distribution.updatedAt.toISOString(),
  };
};
