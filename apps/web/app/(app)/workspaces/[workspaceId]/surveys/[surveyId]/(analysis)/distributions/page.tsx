import { notFound } from "next/navigation";
import { AuthenticationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { SurveyAnalysisNavigation } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/SurveyAnalysisNavigation";
import { SurveyAnalysisCTA } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SurveyAnalysisCTA";
import { SurveyAnalysisTitle } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/SurveyAnalysisTitle";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { IS_FORMBRICKS_CLOUD, IS_STORAGE_CONFIGURED } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getUser } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { DistributionsList } from "@/modules/distributions/components/distributions-list";
import { getSegments, redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { RestrictedSurveyBanner } from "@/modules/survey/visibility/components/restricted-survey-banner";
import { getSurveyVisibilityViewer } from "@/modules/survey/visibility/lib/gate";
import { showRestrictedBanner } from "@/modules/survey/visibility/lib/markers";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const Page = async (props: Readonly<{ params: Promise<{ workspaceId: string; surveyId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  const { session, organization, isReadOnly, canManage, workspace, isOwner, isManager } = await getSurveyAuth(
    params.workspaceId,
    params.surveyId
  );

  const visibleSurveyWherePromise = getUserVisibleSurveyWhere(session.user.id, organization.id);
  const [survey, user, contactsAccess, responseCount] = await Promise.all([
    Promise.all([getSurvey(params.surveyId), visibleSurveyWherePromise]).then(
      ([storedSurvey, visibleSurveyWhere]) =>
        storedSurvey &&
        redactSurveySegmentForViewer(storedSurvey, { workspaceId: workspace.id, visibleSurveyWhere })
    ),
    getUser(session.user.id),
    getFeatureAccess(organization.id, "contacts"),
    getResponseCountBySurveyId(params.surveyId),
  ]);

  // Only a link survey has distributions; an app survey's tab doesn't exist.
  if (survey?.type !== "link") {
    return notFound();
  }

  if (!user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  if (!organization) {
    throw new ResourceNotFoundError(t("common.organization"), null);
  }

  const [segments, aiConfig, { surveyVisibilityGate, visibility, surveyAccess, ownerName }] =
    await Promise.all([
      contactsAccess === "on" ? getSegments(workspace.id, await visibleSurveyWherePromise) : [],
      getOrganizationAIConfig(organization.id),
      getSurveyVisibilityViewer(survey, session.user.id, organization.id),
    ]);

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
            publicDomain={getPublicDomain()}
            responseCount={responseCount}
            segments={segments}
            contactsAccess={contactsAccess}
            isOwnerOrManager={isOwner || isManager}
            isFormbricksCloud={IS_FORMBRICKS_CLOUD}
            isStorageConfigured={IS_STORAGE_CONFIGURED}
            aiUnavailableReason={getAISmartToolsUnavailableReason(aiConfig) ?? null}
          />
        }>
        <SurveyAnalysisNavigation survey={survey} activeId="distributions" />
      </PageHeader>
      {showRestrictedBanner({
        enforced: surveyVisibilityGate.enforced,
        visibility,
        access: surveyAccess,
      }) && <RestrictedSurveyBanner ownerName={ownerName} />}
      <DistributionsList workspaceId={workspace.id} surveyId={survey.id} isReadOnly={isReadOnly} />
    </PageContentWrapper>
  );
};

export default Page;
