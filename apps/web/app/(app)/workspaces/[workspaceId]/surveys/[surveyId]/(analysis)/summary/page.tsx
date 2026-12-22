import { notFound } from "next/navigation";
import { AuthenticationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { SurveyAnalysisNavigation } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/SurveyAnalysisNavigation";
import { SummaryPage } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SummaryPage";
import { SurveyAnalysisCTA } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SurveyAnalysisCTA";
import { getSurveySummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/surveySummary";
import { SurveyAnalysisTitle } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/SurveyAnalysisTitle";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { DEFAULT_LOCALE, IS_FORMBRICKS_CLOUD, IS_STORAGE_CONFIGURED } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getUser } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSegments, redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { SurveyRetentionNote } from "@/modules/ee/data-retention/components/survey/survey-retention-note";
import { getSurveyDataRetentionContext } from "@/modules/ee/data-retention/lib/survey-context";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { areCustomHeadScriptsEnabled } from "@/modules/survey/lib/custom-head-scripts-policy";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { RestrictedSurveyBanner } from "@/modules/survey/visibility/components/restricted-survey-banner";
import { getSurveyVisibilityViewer } from "@/modules/survey/visibility/lib/gate";
import { showRestrictedBanner } from "@/modules/survey/visibility/lib/markers";
import { IdBadge } from "@/modules/ui/components/id-badge";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const SurveyPage = async (
  props: Readonly<{ params: Promise<{ workspaceId: string; surveyId: string }> }>
) => {
  const params = await props.params;
  const t = await getTranslate();

  const surveyId = params.surveyId;

  if (!surveyId) {
    return notFound();
  }

  const { session, isReadOnly, canManage, workspace, organization, isOwner, isManager } = await getSurveyAuth(
    params.workspaceId,
    surveyId
  );

  const [storedSurvey, visibleSurveyWhere] = await Promise.all([
    getSurvey(params.surveyId),
    getUserVisibleSurveyWhere(session.user.id, organization.id),
  ]);

  if (!storedSurvey) {
    return notFound();
  }

  // ENG-7539: the survey's segment reaches the browser, so its filters name only surveys this viewer sees.
  const survey = await redactSurveySegmentForViewer(storedSurvey, {
    workspaceId: workspace.id,
    visibleSurveyWhere,
  });

  const user = await getUser(session.user.id);

  if (!user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  const contactsAccess = await getFeatureAccess(organization.id, "contacts");
  const isContactsEnabled = contactsAccess === "on";
  // ENG-3282: segments reach the browser, so their survey references name only surveys this viewer sees.
  const segments = isContactsEnabled ? await getSegments(workspace.id, visibleSurveyWhere) : [];

  if (!organization) {
    throw new ResourceNotFoundError(t("common.organization"), null);
  }
  const organizationBilling = await getOrganizationBilling(organization.id);
  if (!organizationBilling) {
    throw new ResourceNotFoundError(t("common.organization"), organization.id);
  }
  const isQuotasAllowed = await getIsQuotasEnabled(organization.id);

  const aiConfig = await getOrganizationAIConfig(organization.id);
  const aiUnavailableReason = getAISmartToolsUnavailableReason(aiConfig) ?? null;

  // Fetch initial survey summary data on the server to prevent duplicate API calls during hydration
  const [initialSurveySummary, { surveyVisibilityGate, visibility, surveyAccess, ownerName }, dataRetention] =
    await Promise.all([
      getSurveySummary(surveyId),
      getSurveyVisibilityViewer(survey, session.user.id, organization.id),
      getSurveyDataRetentionContext(organization, session.user.id),
    ]);

  const publicDomain = getPublicDomain();

  return (
    <PageContentWrapper>
      <PageHeader
        wrapCta
        pageTitle={<SurveyAnalysisTitle />}
        cta={
          <SurveyAnalysisCTA
            isReadOnly={isReadOnly}
            canManage={canManage}
            user={user}
            publicDomain={publicDomain}
            responseCount={initialSurveySummary?.meta.totalResponses ?? 0}
            segments={segments}
            contactsAccess={contactsAccess}
            isOwnerOrManager={isOwner || isManager}
            isFormbricksCloud={IS_FORMBRICKS_CLOUD}
            areHeadScriptsEnabled={areCustomHeadScriptsEnabled()}
            isStorageConfigured={IS_STORAGE_CONFIGURED}
            aiUnavailableReason={aiUnavailableReason}
          />
        }>
        <SurveyAnalysisNavigation survey={survey} activeId="summary" />
      </PageHeader>
      {showRestrictedBanner({
        enforced: surveyVisibilityGate.enforced,
        visibility,
        access: surveyAccess,
      }) && <RestrictedSurveyBanner ownerName={ownerName} />}
      {dataRetention ? (
        <SurveyRetentionNote
          surveyId={survey.id}
          organizationId={dataRetention.organizationId}
          timeZone={dataRetention.timeZone}
        />
      ) : null}
      <SummaryPage
        survey={survey}
        surveyId={params.surveyId}
        locale={user.locale ?? DEFAULT_LOCALE}
        initialSurveySummary={initialSurveySummary}
        isQuotasAllowed={isQuotasAllowed}
        isReadOnly={isReadOnly}
      />

      <IdBadge id={surveyId} label={t("common.survey_id")} variant="column" />
    </PageContentWrapper>
  );
};

export default SurveyPage;
