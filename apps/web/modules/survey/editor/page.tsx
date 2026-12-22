import { Metadata } from "next";
import { notFound } from "next/navigation";
import { type TSurvey } from "@formbricks/types/surveys/types";
import {
  DEFAULT_LOCALE,
  IS_FORMBRICKS_CLOUD,
  IS_RECAPTCHA_CONFIGURED,
  IS_STORAGE_CONFIGURED,
  MAIL_FROM,
  SURVEY_BG_COLORS,
  UNSPLASH_ACCESS_KEY,
} from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { getTranslate } from "@/lingodotdev/server";
import { canManageBrandKits } from "@/modules/brand-kits/lib/authorization";
import { getSurveyBrandKit } from "@/modules/brand-kits/lib/service";
import { getCustomCssSource } from "@/modules/custom-css/components/lib/draft";
import { hasStylesInHeadScripts } from "@/modules/custom-css/components/lib/hints";
import { type TSurveyCustomCssEditorConfig } from "@/modules/custom-css/components/types";
import { getCustomCssHealth, toDeliveredCustomCss } from "@/modules/custom-css/lib/delivery";
import { parseStoredCustomCss } from "@/modules/custom-css/lib/service";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { getSegments, redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { getSurveyLinkedCreatives } from "@/modules/ee/creatives/lib/survey-linked-creatives";
import { getSurveyDataRetentionContext } from "@/modules/ee/data-retention/lib/survey-context";
import {
  getIsContactsEnabled,
  getIsQuotasEnabled,
  getIsSpamProtectionEnabled,
  getIsWorkflowsEnabled,
} from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getEditorFeatureAccess } from "@/modules/survey/editor/lib/editor-feature-access";
import { getOtherDirectorySegmentId } from "@/modules/survey/editor/lib/segment-directory";
import { getFollowUpTeamMemberDetails } from "@/modules/survey/editor/lib/team";
import { getUserEmail } from "@/modules/survey/editor/lib/user";
import { getWorkspaceLanguages } from "@/modules/survey/editor/lib/workspace";
import { getSurveyFollowUpsPermission } from "@/modules/survey/follow-ups/lib/utils";
import { getActionClasses } from "@/modules/survey/lib/action-class";
import { areCustomHeadScriptsEnabled } from "@/modules/survey/lib/custom-head-scripts-policy";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { getResponseCountsBySurveyId } from "@/modules/survey/lib/response";
import { getSurvey } from "@/modules/survey/lib/survey";
import { canReadSurveyInWorkspace, getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import { getWorkspaceWithTeamIds } from "@/modules/survey/lib/workspace";
import { SURVEY_SCHEDULING_CONFIG } from "@/modules/survey/scheduling/lib/constants";
import { getSurveyVisibilityViewer } from "@/modules/survey/visibility/lib/gate";
import { ErrorComponent } from "@/modules/ui/components/error-component";
import { SurveyEditor } from "./components/survey-editor";
import { getUserLocale } from "./lib/user";

type TSurveyEditorPageParams = { params: Promise<{ workspaceId: string; surveyId: string }> };

// Re-exported by the /edit route file — Next only reads metadata from the route segment's own module.
export const generateSurveyEditorMetadata = async (props: TSurveyEditorPageParams): Promise<Metadata> => {
  const params = await props.params;
  const t = await getTranslate();

  // Metadata resolves independently of the page's own access check, so the survey name only goes
  // into the title once the caller may read this survey through this workspace.
  if (!(await canReadSurveyInWorkspace(params.workspaceId, params.surveyId))) {
    return { title: t("common.survey") };
  }

  const survey = await getSurvey(params.surveyId);
  return { title: t("workspace.surveys.edit.edit_survey_title", { surveyName: survey.name }) };
};

export const SurveyEditorPage = async (props: {
  readonly params: Promise<{ workspaceId: string; surveyId: string }>;
  readonly searchParams: Promise<{ mode?: string }>;
}) => {
  const searchParams = await props.searchParams;
  const params = await props.params;

  // Gated here rather than by a layout: the editor lives in its own route group
  // ((survey-editor)) with its own layout, so it does not inherit the guard on
  // (app)/workspaces/[workspaceId]/surveys/[surveyId]/layout.tsx.
  const {
    session,
    isMember,
    hasReadAccess,
    currentUserMembership,
    workspacePermission,
    canManage,
    workspace,
    organization,
    isOwner,
    isManager,
  } = await getSurveyAuth(params.workspaceId, params.surveyId);

  // A viewer who may only read this workspace may not edit the survey, and 404s like any other
  // inaccessible resource. Known from the auth context alone, so it is decided before anything loads.
  if (isMember && hasReadAccess) {
    return notFound();
  }

  // ENG-3793: every read below starts at once. Each waits only for what it actually needs (a few for
  // the survey or an entitlement), not for an earlier stage. The organization comes from the auth
  // context, which loaded it for the workspace, so the editor no longer re-reads it (or its billing).
  const organizationId = organization.id;
  const userId = session.user.id;

  const surveyPromise = getSurvey(params.surveyId);
  const visibleSurveyWherePromise = getUserVisibleSurveyWhere(userId, organizationId);
  const workspaceWithTeamIdsPromise = getWorkspaceWithTeamIds(params.workspaceId);
  const surveyBrandKitPromise = getSurveyBrandKit(params.surveyId);
  const isSurveyFollowUpsAllowedPromise = getSurveyFollowUpsPermission(organizationId);
  const isQuotasAllowedPromise = getIsQuotasEnabled(organizationId);
  // Drives the Follow-ups deprecation: the tab only survives where Workflows cannot replace it.
  const isWorkflowsAllowedPromise = getIsWorkflowsEnabled(organizationId);
  const featureAccessPromise = getFeatureAccessMap(organizationId);

  const editorDataPromise = Promise.all([
    // ENG-7539: the survey's own segment reaches the browser too, its filters naming only surveys this
    // viewer sees; a save puts the ids it leaves out back.
    Promise.all([surveyPromise, visibleSurveyWherePromise]).then(([loadedSurvey, visibleSurveyWhere]) =>
      redactSurveySegmentForViewer(loadedSurvey, { workspaceId: workspace.id, visibleSurveyWhere })
    ),
    workspaceWithTeamIdsPromise,
    getActionClasses(workspace.id),
    getContactAttributeKeys(workspace.id),
    getResponseCountsBySurveyId(params.surveyId),
    // ENG-3282: segments reach the browser, so their survey references name only surveys this viewer sees.
    visibleSurveyWherePromise.then((where) => getSegments(workspace.id, where)),
    getWorkspaceContactDirectoryId(workspace.id),
    getOtherDirectorySegmentId(params.surveyId),
    getWorkspaceLanguages(workspace.id),
    isQuotasAllowedPromise.then((isAllowed) => (isAllowed ? getQuotas(params.surveyId) : [])),
    // getSurveyAuth has proven the survey belongs to this workspace.
    getSurveyLinkedCreatives({ surveyId: params.surveyId, workspaceId: workspace.id }),
  ]);

  const entitlementsPromise = Promise.all([
    isSurveyFollowUpsAllowedPromise,
    getIsSpamProtectionEnabled(organizationId),
    isQuotasAllowedPromise,
    getExternalUrlsPermission(organizationId),
    getIsContactsEnabled(organizationId),
    isWorkflowsAllowedPromise,
    featureAccessPromise,
    // The Styling tab links owners and managers to the kit's editor.
    canManageBrandKits({ type: "user", id: userId }, organizationId),
  ]);

  const viewerDataPromise = Promise.all([
    getUserLocale(userId),
    getUserEmail(userId),
    getSurveyDataRetentionContext(organization, userId),
    surveyPromise.then((loadedSurvey) => getSurveyVisibilityViewer(loadedSurvey, userId, organizationId)),
    // The recipient picker lives in the Follow-ups tab, so its team members load only with the tab.
    Promise.all([
      surveyPromise,
      workspaceWithTeamIdsPromise,
      isSurveyFollowUpsAllowedPromise,
      isWorkflowsAllowedPromise,
      featureAccessPromise,
    ]).then(([loadedSurvey, loadedWorkspace, followUpsAllowed, workflowsAllowed, featureAccess]) =>
      getFollowUpTeamMemberDetails({
        teamIds: loadedWorkspace?.teamIds ?? [],
        followUpCount: loadedSurvey.followUps.length,
        isSurveyFollowUpsAllowed: followUpsAllowed,
        isWorkflowsAllowed: workflowsAllowed,
        followUpsAccess: featureAccess["follow-ups"],
      })
    ),
    // The kit's CSS (source, compiled output and the previous revision) stays on the server; the editor
    // gets only what the Custom CSS card shows. It is the CSS of the kit the survey is saved with (ENG-7663).
    Promise.all([
      surveyPromise,
      workspaceWithTeamIdsPromise,
      surveyBrandKitPromise,
      featureAccessPromise,
    ]).then(
      async ([loadedSurvey, loadedWorkspace, { customCss: storedKitCustomCss, ...kit }, featureAccess]) => ({
        brandKit: kit,
        customCssEditor: await getSurveyCustomCssEditorConfig({
          storedWorkspaceCustomCss: storedKitCustomCss,
          survey: loadedSurvey,
          workspaceHeadScripts: loadedWorkspace?.customHeadScripts ?? null,
          organizationId,
          planAllowed: featureAccess["custom-css"] === "on",
        }),
      })
    ),
  ]);

  const [editorData, entitlements, viewerData] = await Promise.all([
    editorDataPromise,
    entitlementsPromise,
    viewerDataPromise,
  ]);
  const [
    survey,
    workspaceWithTeamIds,
    actionClasses,
    contactAttributeKeys,
    { responseCount, finishedResponseCount },
    segments,
    contactDirectoryId,
    otherDirectorySegmentId,
    workspaceLanguages,
    quotas,
    linkedCreatives,
  ] = editorData;
  const [
    isSurveyFollowUpsAllowed,
    isSpamProtectionAllowed,
    isQuotasAllowed,
    isExternalUrlsAllowed,
    isUserTargetingAllowed,
    isWorkflowsAllowed,
    featureAccess,
    canEditBrandKits,
  ] = entitlements;
  const [
    locale,
    userEmail,
    dataRetention,
    { surveyVisibilityGate, visibility, surveyAccess, ownerName },
    teamMemberDetails,
    { brandKit, customCssEditor },
  ] = viewerData;

  if (!workspaceWithTeamIds || !survey) {
    return notFound();
  }

  if (!actionClasses || !contactAttributeKeys || !userEmail) {
    return <ErrorComponent />;
  }

  const isCxMode = searchParams.mode === "cx";
  const publicDomain = getPublicDomain();

  return (
    <SurveyEditor
      survey={survey}
      workspace={workspaceWithTeamIds}
      actionClasses={actionClasses}
      contactAttributeKeys={contactAttributeKeys}
      responseCount={responseCount}
      finishedResponseCount={finishedResponseCount}
      membershipRole={currentUserMembership.role}
      workspacePermission={workspacePermission}
      canManageWorkspace={canManage}
      colors={SURVEY_BG_COLORS}
      segments={segments}
      isUserTargetingAllowed={isUserTargetingAllowed}
      hasContactDirectory={contactDirectoryId !== null}
      otherDirectorySegmentId={otherDirectorySegmentId}
      isSpamProtectionAllowed={isSpamProtectionAllowed}
      workspaceLanguages={workspaceLanguages}
      isFormbricksCloud={IS_FORMBRICKS_CLOUD}
      isUnsplashConfigured={!!UNSPLASH_ACCESS_KEY}
      isCxMode={isCxMode}
      surveySchedulingConfig={SURVEY_SCHEDULING_CONFIG}
      locale={locale ?? DEFAULT_LOCALE}
      mailFrom={MAIL_FROM ?? "hola@formbricks.com"}
      isSurveyFollowUpsAllowed={isSurveyFollowUpsAllowed}
      isWorkflowsAllowed={isWorkflowsAllowed}
      userEmail={userEmail}
      teamMemberDetails={teamMemberDetails}
      isStorageConfigured={IS_STORAGE_CONFIGURED}
      isQuotasAllowed={isQuotasAllowed}
      quotas={quotas}
      isExternalUrlsAllowed={isExternalUrlsAllowed}
      publicDomain={publicDomain}
      featureUpsell={{
        featureAccess: getEditorFeatureAccess(featureAccess, {
          isRecaptchaConfigured: IS_RECAPTCHA_CONFIGURED,
        }),
        organizationId,
        isFormbricksCloud: IS_FORMBRICKS_CLOUD,
        isOwnerOrManager: isOwner || isManager,
      }}
      surveyVisibilityGate={surveyVisibilityGate}
      visibility={visibility}
      surveyAccess={surveyAccess}
      ownerName={ownerName}
      customCssEditor={customCssEditor}
      dataRetention={dataRetention}
      linkedCreatives={linkedCreatives}
      brandKit={brandKit}
      canEditBrandKits={canEditBrandKits}
    />
  );
};

/**
 * What the survey's Custom CSS card needs (ENG-3553), mirroring the server's own rules: the inherited
 * workspace CSS as source (read-only) and as delivered compiled output (for the preview), the health
 * of both saved values, the plan gate, and, where head scripts run, whether either set of Custom Head
 * Scripts already adds page styles. Survey edit permission is the editor's own: reaching it is it.
 */
const getSurveyCustomCssEditorConfig = async (params: {
  storedWorkspaceCustomCss: unknown;
  survey: TSurvey;
  workspaceHeadScripts: string | null;
  organizationId: string;
  planAllowed: boolean;
}): Promise<TSurveyCustomCssEditorConfig> => {
  const workspaceCustomCss = parseStoredCustomCss(params.storedWorkspaceCustomCss);
  const [workspaceCompiled, workspaceHealth, surveyHealth] = await Promise.all([
    toDeliveredCustomCss(workspaceCustomCss, "workspace"),
    getCustomCssHealth(workspaceCustomCss, "workspace"),
    getCustomCssHealth(params.survey.customCss, "survey"),
  ]);

  return {
    planAllowed: params.planAllowed,
    hasHeadScriptStyles:
      areCustomHeadScriptsEnabled() &&
      (hasStylesInHeadScripts(params.workspaceHeadScripts) ||
        hasStylesInHeadScripts(params.survey.customHeadScripts)),
    surveyStatus: surveyHealth.status,
    workspace: {
      source: getCustomCssSource(workspaceCustomCss),
      compiled: workspaceCompiled ?? null,
      status: workspaceHealth.status,
    },
  };
};
