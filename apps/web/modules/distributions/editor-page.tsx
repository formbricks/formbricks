import "server-only";
import { notFound } from "next/navigation";
import { toV3DistributionResource } from "@/app/api/v3/surveys/[surveyId]/distributions/lib/serializers";
import { IS_FORMBRICKS_CLOUD, IS_RECAPTCHA_CONFIGURED, IS_STORAGE_CONFIGURED } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getUser } from "@/lib/user/service";
import {
  getIsSpamProtectionEnabled,
  getRemoveBrandingPermission,
} from "@/modules/ee/license-check/lib/utils";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getEditorFeatureAccess } from "@/modules/survey/editor/lib/editor-feature-access";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { createDraftPreviewToken } from "@/modules/survey/link/lib/draft-preview-token";
import { getBasicSurveyMetadata } from "@/modules/survey/link/lib/metadata-utils";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { FeatureUpsellProvider } from "@/modules/upsell/components/feature-upsell-context";
import { LinkEditor } from "./components/link-editor/link-editor";
import { canEditDistributions } from "./lib/edit-access";
import { getEditorLayout } from "./lib/editor-layout";
import {
  type TDistributionRecord,
  type TDistributionSurvey,
  getDistribution,
  getDistributionSurvey,
  getSurveyLinkDistribution,
} from "./lib/service";
import { getDistributionStats } from "./lib/stats";
import { EMPTY_DISTRIBUTION_STATS } from "./lib/stats-math";
import { hasDistributions } from "./lib/survey-distributions";

type TParams = Promise<{ workspaceId: string; surveyId: string; distributionId: string }>;

/** The distribution as `GET /api/v3/surveys/{surveyId}/distributions/{id}` returns it, so saves start from it. */
const toResource = async (survey: TDistributionSurvey, record: TDistributionRecord) => {
  const stats = await getDistributionStats({ survey, distributions: [record] });
  return toV3DistributionResource(record, {
    defaultLanguage: survey.defaultLanguage,
    stats: stats.get(record.id) ?? EMPTY_DISTRIBUTION_STATS,
  });
};

/**
 * A distribution's editor (`/distributions/{id}/edit`): the Link editor, with the cards and preview the
 * distribution's type gets (`getEditorLayout`). A type without an editor yet is not found. Members who can't
 * change the survey see it read-only.
 */
export const DistributionEditorPage = async ({ params }: Readonly<{ params: TParams }>) => {
  const { workspaceId, surveyId, distributionId } = await params;
  const { session, organization, isReadOnly, isOwner, isManager } = await getSurveyAuth(
    workspaceId,
    surveyId
  );

  const [distributionSurvey, record, surveyLink] = await Promise.all([
    getDistributionSurvey(surveyId),
    getDistribution(surveyId, distributionId),
    getSurveyLinkDistribution(surveyId),
  ]);
  const layout = record ? getEditorLayout(record.type) : null;
  if (!distributionSurvey || !hasDistributions(distributionSurvey) || !record || !layout) notFound();

  const survey = await getSurveyWithMetadata(surveyId);
  const [distribution, canWrite, featureAccess, isSpamProtectionAllowed, workspaceContext, preview, user] =
    await Promise.all([
      toResource(distributionSurvey, record),
      canEditDistributions({ userId: session.user.id, surveyId, isReadOnly }),
      getFeatureAccessMap(organization.id),
      getIsSpamProtectionEnabled(organization.id),
      getWorkspaceContextForLinkSurvey(workspaceId, survey.brandKitId),
      // What a shared link shows when the share card leaves a field empty: the survey's own texts.
      getBasicSurveyMetadata(surveyId, "default", { ...survey, metadata: {} }),
      // An Email embed shows the email as it goes to the signed-in user, who gets its Send preview.
      record.type === "email_embed" ? getUser(session.user.id) : null,
    ]);

  const look = resolveSurveyLook({
    kit: { ...workspaceContext.workspace, ...workspaceContext.brandKitImages },
    survey: { styling: survey.styling, metadata: { ogImage: undefined } },
    isBrandingRemovable: await getRemoveBrandingPermission(workspaceContext.organizationId),
  });

  const languageCodes = survey.languages
    .filter((surveyLanguage) => surveyLanguage.default || surveyLanguage.enabled)
    .map(({ language }) => language.code)
    .filter((code) => code !== distributionSurvey.defaultLanguage);

  return (
    <FeatureUpsellProvider
      value={{
        // Spam protection is hidden, not sold, while the instance has no reCAPTCHA keys.
        featureAccess: getEditorFeatureAccess(featureAccess, {
          isRecaptchaConfigured: IS_RECAPTCHA_CONFIGURED,
        }),
        organizationId: organization.id,
        isFormbricksCloud: IS_FORMBRICKS_CLOUD,
        isOwnerOrManager: isOwner || isManager,
      }}>
      <LinkEditor
        workspaceId={workspaceId}
        surveyName={survey.name}
        initialDistribution={distribution}
        initialPin={canWrite ? record.pin : null}
        layout={layout}
        surveyLink={
          surveyLink && !record.isSurveyLink
            ? {
                id: surveyLink.id,
                status: surveyLink.status,
                access: surveyLink.access,
                hasPin: Boolean(surveyLink.pin),
                isVerifyEmailEnabled: surveyLink.isVerifyEmailEnabled,
                recaptchaEnabled: (surveyLink.recaptcha as { enabled?: boolean } | null)?.enabled === true,
              }
            : null
        }
        languages={{ defaultLanguage: distributionSurvey.defaultLanguage, otherLanguages: languageCodes }}
        preview={{
          fallback: { title: preview.title, description: preview.description },
          brandColor: look.styling.brandColor?.light,
          faviconUrl: look.faviconUrl,
          kitImageUrl: look.linkPreviewImage,
          domain: new URL(getPublicDomain()).host,
        }}
        draftPreviewToken={createDraftPreviewToken(record.id)}
        publicDomain={getPublicDomain()}
        userEmail={user?.email ?? ""}
        isPrettyUrlAvailable={!IS_FORMBRICKS_CLOUD}
        isStorageConfigured={IS_STORAGE_CONFIGURED}
        isSpamProtectionAllowed={isSpamProtectionAllowed}
        isReadOnly={!canWrite}
      />
    </FeatureUpsellProvider>
  );
};
