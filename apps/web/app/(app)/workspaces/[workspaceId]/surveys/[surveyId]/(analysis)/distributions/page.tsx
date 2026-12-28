import { notFound } from "next/navigation";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { SurveyAnalysisNavigation } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/SurveyAnalysisNavigation";
import { SurveyAnalysisCTA } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SurveyAnalysisCTA";
import { SurveyAnalysisTitle } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/SurveyAnalysisTitle";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTranslate } from "@/lingodotdev/server";
import { DistributionsList } from "@/modules/distributions/components/distributions-list";
import { canEditDistributions } from "@/modules/distributions/lib/edit-access";
import { hasDistributions } from "@/modules/distributions/lib/survey-distributions";
import { redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { RestrictedSurveyBanner } from "@/modules/survey/visibility/components/restricted-survey-banner";
import { getSurveyVisibilityViewer } from "@/modules/survey/visibility/lib/gate";
import { showRestrictedBanner } from "@/modules/survey/visibility/lib/markers";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const Page = async (props: Readonly<{ params: Promise<{ workspaceId: string; surveyId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  const { session, organization, isReadOnly, canManage, workspace } = await getSurveyAuth(
    params.workspaceId,
    params.surveyId
  );

  const visibleSurveyWherePromise = getUserVisibleSurveyWhere(session.user.id, organization.id);
  const [survey, responseCount] = await Promise.all([
    Promise.all([getSurvey(params.surveyId), visibleSurveyWherePromise]).then(
      ([storedSurvey, visibleSurveyWhere]) =>
        storedSurvey &&
        redactSurveySegmentForViewer(storedSurvey, { workspaceId: workspace.id, visibleSurveyWhere })
    ),
    getResponseCountBySurveyId(params.surveyId),
  ]);

  if (!survey || !hasDistributions(survey)) {
    return notFound();
  }

  if (!organization) {
    throw new ResourceNotFoundError(t("common.organization"), null);
  }

  const [aiConfig, { surveyVisibilityGate, visibility, surveyAccess, ownerName }, canEdit] =
    await Promise.all([
      getOrganizationAIConfig(organization.id),
      getSurveyVisibilityViewer(survey, session.user.id, organization.id),
      canEditDistributions({ userId: session.user.id, surveyId: survey.id, isReadOnly }),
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
            publicDomain={getPublicDomain()}
            responseCount={responseCount}
            aiUnavailableReason={getAISmartToolsUnavailableReason(aiConfig) ?? null}
            isOnDistributionsTab
          />
        }>
        <SurveyAnalysisNavigation survey={survey} activeId="distributions" />
      </PageHeader>
      {showRestrictedBanner({
        enforced: surveyVisibilityGate.enforced,
        visibility,
        access: surveyAccess,
      }) && <RestrictedSurveyBanner ownerName={ownerName} />}
      <DistributionsList workspaceId={workspace.id} surveyId={survey.id} isReadOnly={!canEdit} />
    </PageContentWrapper>
  );
};

export default Page;
