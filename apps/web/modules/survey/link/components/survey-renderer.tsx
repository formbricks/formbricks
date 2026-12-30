import { notFound } from "next/navigation";
import { type Response } from "@formbricks/database/prisma-browser";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import {
  APP_RELEASE_VERSION,
  IMPRINT_URL,
  IS_FORMBRICKS_CLOUD,
  IS_RECAPTCHA_CONFIGURED,
  PRIVACY_URL,
  RECAPTCHA_SITE_KEY,
  TERMS_URL,
} from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getCreativeAttribution } from "@/modules/ee/creatives/lib/attribution";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { ContinuableSurvey } from "@/modules/survey/link/components/continuable-survey";
import { InviteSurvey } from "@/modules/survey/link/components/invite-survey";
import { PinScreen } from "@/modules/survey/link/components/pin-screen";
import { SurveyCompletedMessage } from "@/modules/survey/link/components/survey-completed-message";
import { SurveyInactive } from "@/modules/survey/link/components/survey-inactive";
import { VerifyEmail } from "@/modules/survey/link/components/verify-email-lazy";
import type { TLinkSurvey } from "@/modules/survey/link/lib/data";
import { getEmailVerificationDetails } from "@/modules/survey/link/lib/helper";
import type { TLinkEntryDistribution } from "@/modules/survey/link/lib/link-entry";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";
import {
  getLinkSurveyPageCustomCss,
  omitCustomCssSource,
} from "@/modules/survey/link/lib/respondent-custom-css";
import { singleSearchParamValue } from "@/modules/survey/link/lib/single-use-link";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { hasUserIdSearchParam } from "@/modules/survey/link/lib/user-id";
import { getGateLocale, resolveLinkSurveyLanguage } from "@/modules/survey/link/lib/utils";
import { TWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";

interface SurveyRendererProps {
  /** On `/s/`, the survey carries its distribution's link settings (see `getLinkEntry`). */
  survey: TLinkSurvey;
  /**
   * The distribution `/s/` opened, whose PIN and email verification the gate screens check. `/c/` and `/i/`
   * pass none: their screens check the Survey link's.
   */
  distribution?: Pick<TLinkEntryDistribution, "id" | "isSurveyLink">;
  /** The `/s/` distribution's Finish later setting; a page without one asks for no key. */
  isFinishLaterOn?: boolean;
  /** Whether `/s/` found this browser's key for the distribution (ADR 0124). */
  mayContinue?: boolean;
  searchParams: TLinkSurveySearchParams;
  singleUseId?: string;
  singleUseResponse?: Pick<Response, "id" | "finished">;
  contactId?: string;
  allowUrlUserIdLookup?: boolean;
  isPreview: boolean;
  // New props - pre-fetched in parent
  workspaceContext: TWorkspaceContextForLinkSurvey;
  locale: TUserLocale;
  /** The respondent's languages from the Accept-Language header, most preferred first. */
  acceptedLanguages: string[];
  responseCount?: number;
  /**
   * The token of an `/i/` page's live invite, which the gate already let through (ADR 0093, 0094): the page
   * renders without the survey, which the invite's open call fetches, and with the token the PIN and email
   * verification don't apply.
   */
  inviteToken?: string;
}

/**
 * Renders link survey with pre-fetched data from parent.
 *
 * This function receives all necessary data as props to avoid additional
 * database queries. The parent (page.tsx) fetches data in parallel stages
 * to minimize latency for users geographically distant from servers.
 *
 * @param workspaceContext - Pre-fetched workspace and organization data
 * @param locale - User's locale from Accept-Language header
 * @param acceptedLanguages - Every language in the Accept-Language header, for browser language auto-selection
 * @param responseCount - Conditionally fetched if showResponseCount is enabled
 */
export const renderSurvey = async ({
  survey,
  distribution,
  isFinishLaterOn = false,
  mayContinue = false,
  searchParams,
  singleUseId,
  singleUseResponse,
  contactId,
  allowUrlUserIdLookup = false,
  isPreview,
  workspaceContext,
  locale,
  acceptedLanguages,
  responseCount,
  inviteToken,
}: SurveyRendererProps) => {
  const isEmbed = searchParams.embed === "true";

  // The survey's content language, and the locale everything around that content is translated in.
  // Both are resolved once, here, so a gate screen can never disagree with the survey behind it.
  const { langParam, languageCode } = resolveLinkSurveyLanguage({
    survey,
    lang: searchParams.lang,
    acceptedLanguages,
  });
  const gateLocale = getGateLocale({ langParam, languageCode, survey, fallbackLocale: locale });

  // Archived surveys are absent from the workspace for respondents — treat the public link as a
  // missing survey (same as a draft or non-link survey) rather than showing an inactive/scheduled state.
  if (!isLinkSurveyServable(survey)) {
    notFound();
  }

  // Extract workspace from pre-fetched context
  const { workspace } = workspaceContext;

  // Every prop passed to a client component is serialized into the RSC payload and readable in the
  // page source, so the survey handed to them must never carry the PIN — the pin gate itself stays
  // server-side (see the `survey.pin` branch below and `POST /api/internal/link-survey-pin-verifications`)
  // — nor its stored custom CSS, which carries the editable source. Compiled CSS goes through `customCss` below.
  const publicSurvey: TSurvey = { ...omitCustomCssSource(survey), pin: null };

  // The single-use link exactly as it appears in the URL. The PIN and verify-email screens hand it back to
  // their routes, which repeat the single-use check this page already passed (ENG-4041). A repeated
  // parameter arrives as an array, which those routes' schemas would reject outright, leaving the gate
  // impossible to pass.
  const linkSuId = singleSearchParamValue(searchParams.suId);
  const linkSuToken = singleSearchParamValue(searchParams.suToken);

  const isSpamProtectionEnabled = Boolean(IS_RECAPTCHA_CONFIGURED && survey.recaptcha?.enabled);

  if (survey.status !== "inProgress") {
    return (
      <SurveyInactive
        status={survey.status}
        pauseReason={survey.status === "paused" && survey.publishOn ? "scheduled" : "paused"}
        surveyClosedMessage={survey.surveyClosedMessage}
        workspace={workspace}
      />
    );
  }

  // Check if single-use survey has already been completed
  if (singleUseResponse?.finished) {
    return <SurveyCompletedMessage singleUseMessage={survey.singleUse} workspace={workspace} />;
  }

  // Handle email verification flow if enabled. An invite's token stands in for it (ADR 0094).
  const { gate: verifyEmailGate, verifiedEmail } = getVerifyEmailState({
    survey,
    distribution,
    verifyToken: searchParams.verify,
    isPreview,
    inviteToken,
  });

  if (verifyEmailGate === "fishy") {
    return (
      <VerifyEmail
        survey={publicSurvey}
        distributionId={distribution?.id}
        isErrorComponent={true}
        languageCode={languageCode}
        styling={workspace.styling}
        locale={gateLocale}
      />
    );
  }
  if (verifyEmailGate === "verify") {
    return (
      <VerifyEmail
        singleUseId={linkSuId ?? ""}
        singleUseToken={linkSuToken}
        survey={publicSurvey}
        distributionId={distribution?.id}
        languageCode={languageCode}
        styling={workspace.styling}
        locale={gateLocale}
      />
    );
  }

  const { styling } = resolveSurveyLook({ kit: workspace, survey });
  const publicDomain = getPublicDomain();
  const [canReadUserIdFromUrl, customCss, creativeId] = await Promise.all([
    allowUrlUserIdLookup && !contactId && hasUserIdSearchParam(searchParams)
      ? getIsContactsEnabled(workspaceContext.organizationId)
      : false,
    // An invite's survey gets its CSS from the call that opens the invite, as a PIN survey gets it from
    // the PIN check, so the page renders none for it here.
    inviteToken
      ? undefined
      : getLinkSurveyPageCustomCss({
          workspaceCustomCss: workspaceContext.customCss,
          allowStyleOverwrite: workspace.styling?.allowStyleOverwrite,
          survey,
        }),
    getOpeningCreativeId(survey, searchParams.creativeId, isPreview),
  ]);

  if (inviteToken) {
    return (
      <InviteSurvey
        inviteToken={inviteToken}
        workspace={workspace}
        styling={styling}
        publicDomain={publicDomain}
        languageCode={languageCode}
        isEmbed={isEmbed}
        isPreview={isPreview}
        recaptchaSiteKey={RECAPTCHA_SITE_KEY}
        isSpamProtectionEnabled={isSpamProtectionEnabled}
        responseCount={responseCount}
        creativeId={creativeId}
        IMPRINT_URL={IMPRINT_URL}
        PRIVACY_URL={PRIVACY_URL}
        TERMS_URL={TERMS_URL}
        IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
        rendererVersion={APP_RELEASE_VERSION}
      />
    );
  }

  // Handle PIN-protected surveys
  if (survey.pin) {
    return (
      <PinScreen
        surveyId={survey.id}
        distributionId={distribution?.id}
        isFinishLaterOn={isFinishLaterOn}
        mayContinue={mayContinue}
        styling={styling}
        publicDomain={publicDomain}
        workspace={workspace}
        singleUseId={singleUseId}
        suId={linkSuId}
        suToken={linkSuToken}
        singleUseResponse={singleUseResponse}
        IMPRINT_URL={IMPRINT_URL}
        PRIVACY_URL={PRIVACY_URL}
        TERMS_URL={TERMS_URL}
        IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
        verifiedEmail={verifiedEmail}
        languageCode={languageCode}
        locale={gateLocale}
        isEmbed={isEmbed}
        isPreview={isPreview}
        contactId={contactId}
        canReadUserIdFromUrl={canReadUserIdFromUrl}
        recaptchaSiteKey={RECAPTCHA_SITE_KEY}
        isSpamProtectionEnabled={isSpamProtectionEnabled}
        responseCount={responseCount}
        rendererVersion={APP_RELEASE_VERSION}
      />
    );
  }

  // Render interactive survey with client component for interactivity
  return (
    <ContinuableSurvey
      isFinishLaterOn={isFinishLaterOn}
      mayContinue={mayContinue}
      survey={publicSurvey}
      workspace={workspace}
      styling={styling}
      publicDomain={publicDomain}
      responseCount={responseCount}
      languageCode={languageCode}
      isEmbed={isEmbed}
      singleUseId={singleUseId}
      singleUseResponseId={singleUseResponse?.id}
      contactId={contactId}
      canReadUserIdFromUrl={canReadUserIdFromUrl}
      recaptchaSiteKey={RECAPTCHA_SITE_KEY}
      isSpamProtectionEnabled={isSpamProtectionEnabled}
      isPreview={isPreview}
      verifiedEmail={verifiedEmail}
      IMPRINT_URL={IMPRINT_URL}
      PRIVACY_URL={PRIVACY_URL}
      TERMS_URL={TERMS_URL}
      IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
      customCss={customCss}
      creativeId={creativeId}
      distributionId={distribution?.id}
      rendererVersion={APP_RELEASE_VERSION}
    />
  );
};

/**
 * Where email verification stands: the screen to show instead of the survey (`fishy` for a tampered
 * verification link, `verify` to ask for the email), or none with the verified address. A preview skips the
 * screen, and an invite's token stands in for verification altogether (ADR 0094).
 */
function getVerifyEmailState({
  survey,
  distribution,
  verifyToken,
  isPreview,
  inviteToken,
}: {
  survey: TSurvey;
  distribution: SurveyRendererProps["distribution"];
  verifyToken: string | undefined;
  isPreview: boolean;
  inviteToken: string | undefined;
}): { gate?: "fishy" | "verify"; verifiedEmail?: string } {
  if (!survey.isVerifyEmailEnabled || inviteToken) return {};

  const details = verifyToken ? getEmailVerificationDetails(survey.id, verifyToken, distribution) : undefined;
  if (details?.status === "verified" || isPreview) return { verifiedEmail: details?.email };
  return { gate: details?.status === "fishy" ? "fishy" : "verify", verifiedEmail: details?.email };
}

/**
 * The creative whose link Destination opened this page with `?creativeId=` (ENG-4001). Checked here, so
 * the renderer only ever carries a creative of this workspace that opens this survey; a preview records
 * nothing, so it looks nothing up.
 */
async function getOpeningCreativeId(
  survey: TSurvey,
  creativeIdParam: string | undefined,
  isPreview: boolean
): Promise<string | undefined> {
  if (isPreview || !creativeIdParam) {
    return undefined;
  }
  const openedBy = await getCreativeAttribution({
    creativeId: creativeIdParam,
    workspaceId: survey.workspaceId,
    surveyId: survey.id,
  });
  return openedBy?.id;
}
