import { notFound } from "next/navigation";
import { prisma } from "@formbricks/database";
import { AuthenticationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { SurveyAnalysisNavigation } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/SurveyAnalysisNavigation";
import { ResponsePage } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponsePage";
import { loadLinkedResponse } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/linked-response";
import { SurveyAnalysisCTA } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/components/SurveyAnalysisCTA";
import { SurveyAnalysisTitle } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/SurveyAnalysisTitle";
import { getAISmartToolsUnavailableReason, getOrganizationAIConfig } from "@/lib/ai/service";
import { IS_FORMBRICKS_CLOUD, IS_STORAGE_CONFIGURED, RESPONSES_PER_PAGE } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getResponseCountBySurveyId, getResponses } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTagsByWorkspaceId } from "@/lib/tag/service";
import { getUser } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSegments, redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { hasLinkedCreatives } from "@/modules/ee/creatives/lib/linked-creatives";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { areCustomHeadScriptsEnabled } from "@/modules/survey/lib/custom-head-scripts-policy";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { RestrictedSurveyBanner } from "@/modules/survey/visibility/components/restricted-survey-banner";
import { getSurveyVisibilityViewer } from "@/modules/survey/visibility/lib/gate";
import { showRestrictedBanner } from "@/modules/survey/visibility/lib/markers";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const Page = async (
  props: Readonly<{
    params: Promise<{ workspaceId: string; surveyId: string }>;
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
  }>
) => {
  const [params, searchParams] = await Promise.all([props.params, props.searchParams]);
  const t = await getTranslate();

  const { session, organization, isReadOnly, canManage, workspace, isOwner, isManager } = await getSurveyAuth(
    params.workspaceId,
    params.surveyId
  );

  // ENG-7539: the survey's segment reaches the browser, so its filters name only surveys this viewer sees.
  const visibleSurveyWherePromise = getUserVisibleSurveyWhere(session.user.id, organization.id);
  const [survey, user, tags, contactsAccess, responseCount, isOpenedByCreatives] = await Promise.all([
    Promise.all([getSurvey(params.surveyId), visibleSurveyWherePromise]).then(
      ([storedSurvey, visibleSurveyWhere]) =>
        storedSurvey &&
        redactSurveySegmentForViewer(storedSurvey, { workspaceId: workspace.id, visibleSurveyWhere })
    ),
    getUser(session.user.id),
    getTagsByWorkspaceId(workspace.id),
    getFeatureAccess(organization.id, "contacts"),
    getResponseCountBySurveyId(params.surveyId),
    hasLinkedCreatives(prisma, { surveyId: params.surveyId, workspaceId: workspace.id }),
  ]);

  if (!survey) {
    return notFound();
  }

  if (!user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  if (!organization) {
    throw new ResourceNotFoundError(t("common.organization"), null);
  }

  // ENG-3282: segments reach the browser, so their survey references name only surveys this viewer sees.
  const segments =
    contactsAccess === "on" ? await getSegments(workspace.id, await visibleSurveyWherePromise) : [];

  const publicDomain = getPublicDomain();

  const organizationBilling = await getOrganizationBilling(organization.id);
  if (!organizationBilling) {
    throw new ResourceNotFoundError(t("common.organization"), organization.id);
  }

  const isQuotasAllowed = await getIsQuotasEnabled(organization.id);
  const quotas = isQuotasAllowed ? await getQuotas(survey.id) : [];

  const aiConfig = await getOrganizationAIConfig(organization.id);
  const aiUnavailableReason = getAISmartToolsUnavailableReason(aiConfig) ?? null;

  // Fetch initial responses on the server to prevent duplicate client-side fetch. A response link
  // (`?responseId=`, ADR 0089) names one more, loaded by its ID apart from the list and its filters.
  const [initialResponses, { surveyVisibilityGate, visibility, surveyAccess, ownerName }, linkedResponse] =
    await Promise.all([
      getResponses(params.surveyId, RESPONSES_PER_PAGE, 0, undefined, undefined, {
        withNotShown: true,
        withContactAvailability: true,
        withInviteId: true,
      }),
      getSurveyVisibilityViewer(survey, session.user.id, organization.id),
      loadLinkedResponse({
        surveyId: params.surveyId,
        responseIdParam: searchParams.responseId,
        loadResponse: async (surveyId, responseId) => {
          const [response] = await getResponses(surveyId, 1, 0, { responseIds: [responseId] }, undefined, {
            withNotShown: true,
            withContactAvailability: true,
            withInviteId: true,
          });
          return response ?? null;
        },
      }),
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
            publicDomain={publicDomain}
            responseCount={responseCount}
            segments={segments}
            contactsAccess={contactsAccess}
            isOwnerOrManager={isOwner || isManager}
            isFormbricksCloud={IS_FORMBRICKS_CLOUD}
            areHeadScriptsEnabled={areCustomHeadScriptsEnabled()}
            isStorageConfigured={IS_STORAGE_CONFIGURED}
            aiUnavailableReason={aiUnavailableReason}
          />
        }>
        <SurveyAnalysisNavigation survey={survey} activeId="responses" />
      </PageHeader>
      {showRestrictedBanner({
        enforced: surveyVisibilityGate.enforced,
        visibility,
        access: surveyAccess,
      }) && <RestrictedSurveyBanner ownerName={ownerName} />}
      <ResponsePage
        survey={survey}
        surveyId={params.surveyId}
        environmentTags={tags}
        user={user}
        responsesPerPage={RESPONSES_PER_PAGE}
        locale={user.locale}
        isReadOnly={isReadOnly}
        isQuotasAllowed={isQuotasAllowed}
        quotas={quotas}
        initialResponses={initialResponses}
        isOpenedByCreatives={isOpenedByCreatives}
        linkedResponse={linkedResponse}
      />
    </PageContentWrapper>
  );
};

export default Page;
