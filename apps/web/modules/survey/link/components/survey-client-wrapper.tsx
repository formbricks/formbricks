"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Workspace } from "@formbricks/database/prisma-browser";
import { getContinuedLanguage } from "@formbricks/i18n-utils/survey-language-match";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import { getIngestedStorageKeys } from "@formbricks/types/embedded-data-fields";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import { TResponseHiddenFieldValue } from "@formbricks/types/responses";
import { findElementByIdOrCode } from "@formbricks/types/surveys/element-lookup";
import { TSurvey, TSurveyStyling } from "@formbricks/types/surveys/types";
import { TWorkspaceStyling } from "@formbricks/types/workspace";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import type { TKitLookFields } from "@/modules/brand-kits/lib/kit-look";
import { getSurveyCardLogo } from "@/modules/brand-kits/lib/logo-placement";
import { canLinkContinue } from "@/modules/finish-later/lib/in-progress";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { hasVisibleSurveyLogo } from "@/modules/survey/lib/survey-look";
import { CustomScriptsInjector } from "@/modules/survey/link/components/custom-scripts-injector";
import { LinkSurveyWrapper } from "@/modules/survey/link/components/link-survey-wrapper";
import { OfflineAlert } from "@/modules/survey/link/components/offline-alert";
import { useAppLocale } from "@/modules/survey/link/hooks/use-app-locale";
import { useFinishLater } from "@/modules/survey/link/hooks/use-finish-later";
import { buildSurveyDocumentTitle } from "@/modules/survey/link/lib/document-title";
import {
  getHiddenFieldsFromSearchParams,
  warnOnMissingEmbeddedDataJoin,
} from "@/modules/survey/link/lib/hidden-fields";
import { getFirstOpeningParams, getLinkAnswers, getPrefillValue } from "@/modules/survey/link/lib/prefill";
import { removeParamsFromUrl, removeStartAtFromUrl } from "@/modules/survey/link/lib/start-at";
import { getUserIdFromSearchParams } from "@/modules/survey/link/lib/user-id";
import { getSurveyLanguageTag, getWebAppLocale, isRTLLanguage } from "@/modules/survey/link/lib/utils";
import { SurveyInline } from "@/modules/ui/components/survey";

export interface SurveyClientWrapperProps {
  readonly survey: TSurvey;
  readonly workspace: Pick<Workspace, "customHeadScripts"> & { linkSurveyBranding: boolean } & TKitLookFields;
  readonly styling: TWorkspaceStyling | TSurveyStyling;
  readonly publicDomain: string;
  readonly responseCount?: number;
  readonly languageCode: string;
  readonly isEmbed: boolean;
  readonly singleUseId?: string;
  readonly singleUseResponseId?: string;
  readonly contactId?: string;
  readonly canReadUserIdFromUrl?: boolean;
  readonly recaptchaSiteKey?: string;
  readonly isSpamProtectionEnabled: boolean;
  readonly isPreview: boolean;
  /** An ending opens no other site, so a preview never reaches the page a real respondent is sent to. */
  readonly isRedirectDisabled?: boolean;
  readonly verifiedEmail?: string;
  readonly IMPRINT_URL?: string;
  readonly PRIVACY_URL?: string;
  readonly TERMS_URL?: string;
  readonly IS_FORMBRICKS_CLOUD: boolean;
  readonly pinAuthToken?: string;
  /** The survey invite's token on an `/i/` page (ADR 0094), which every save carries. */
  readonly inviteToken?: string;
  /**
   * The invite's Embedded Data the browser reads, from the call that opened it (ADR 0095). It wins over
   * a link parameter of the same field. Offline support is off on an invite page.
   */
  readonly inviteEmbeddedData?: TResponseHiddenFieldValue;
  /**
   * On a survey link continued in the same browser (ADR 0124), the Embedded Data its response started with.
   * It replaces the link's own parameters, which are then ignored.
   */
  readonly continuedEmbeddedData?: TResponseHiddenFieldValue;
  /**
   * An unfinished response's earlier answers, from the call that opened it (ADR 0090, 0124). The survey opens
   * where they stop, in the response's language, and ignores the link's `startAt`, and its prefill unless
   * `applyLinkAnswers`.
   */
  readonly continuedResponse?: TSurveyContinuedResponse;
  /** The link is a new click in the same email, so its answers replace the earlier ones (ADR 0124). */
  readonly applyLinkAnswers?: boolean;
  /** Compiled workspace + survey custom CSS, resolved server-side (ENG-3552). Never the source. */
  readonly customCss?: TRendererCustomCss;
  /** The creative that opened this survey, already checked server-side from `?creativeId=` (ENG-4001). */
  readonly creativeId?: string;
  /**
   * The distribution whose link opened this survey (ADR 0113), sent with the display and every save. The
   * server checks it on each and refuses them once it isn't open.
   */
  readonly distributionId?: string;
  /** The distribution's Finish later setting. While it is off the survey asks for no key (ADR 0124). */
  readonly isFinishLaterOn?: boolean;
  /** The app's release version, which the survey renderer is loaded under. */
  readonly rendererVersion?: string;
}

export const SurveyClientWrapper = ({
  survey,
  workspace,
  styling,
  publicDomain,
  responseCount,
  languageCode,
  isEmbed,
  singleUseId,
  singleUseResponseId,
  contactId,
  canReadUserIdFromUrl = false,
  recaptchaSiteKey,
  isSpamProtectionEnabled,
  isPreview,
  isRedirectDisabled,
  verifiedEmail,
  IMPRINT_URL,
  PRIVACY_URL,
  TERMS_URL,
  IS_FORMBRICKS_CLOUD,
  pinAuthToken,
  inviteToken,
  inviteEmbeddedData,
  continuedEmbeddedData,
  continuedResponse,
  applyLinkAnswers = false,
  customCss,
  creativeId,
  distributionId,
  isFinishLaterOn = false,
  rendererVersion,
}: SurveyClientWrapperProps) => {
  const { t } = useTranslation();
  const searchParams = useSearchParams();

  // The survey's active language: starts at the server-provided code, then follows the
  // in-survey language switch (via onLanguageChange). The whole shell (i18n strings, logo
  // direction, page lang/dir) keys off this so it stays in sync, not just the document.
  const [currentLanguageCode, setCurrentLanguageCode] = useState(languageCode);
  const [serverLanguageCode, setServerLanguageCode] = useState(languageCode);
  if (serverLanguageCode !== languageCode) {
    setServerLanguageCode(languageCode);
    setCurrentLanguageCode(languageCode);
  }

  useAppLocale(getWebAppLocale(currentLanguageCode, survey));

  const skipPrefilled = searchParams.get("skipPrefilled") === "true";
  // An invite link ignores offline support (spec 5.1): the offline store is per survey and browser, so two
  // invites would share it, and its queue would keep the token where scripts can read it.
  const offlineSupport = !inviteToken && searchParams.get("offlineSupport") === "true";
  // Finish later is for a distribution's own link (ADR 0124): an invite and a single-use link continue without
  // it, and offline support keeps its own copy in the browser.
  const requestContinueKey =
    Boolean(distributionId) &&
    !inviteToken &&
    canLinkContinue({ isFinishLaterOn, isPreview, singleUseId, offlineSupport });
  const userId = canReadUserIdFromUrl ? getUserIdFromSearchParams(searchParams) : undefined;
  const elements = useMemo(() => getElementsFromBlocks(survey.blocks), [survey.blocks]);

  const startAt = searchParams.get("startAt");

  // Extract survey properties outside useMemo to create stable references
  const welcomeCardEnabled = survey.welcomeCard.enabled;

  // `startAt` is a Question ID or a question code; the survey runtime is handed the resolved Question ID.
  const startAtElementId = useMemo(
    () => (startAt ? findElementByIdOrCode(elements, startAt)?.id : undefined),
    [elements, startAt]
  );

  // Validate startAt parameter against survey elements
  const isStartAtValid = useMemo(() => {
    if (!startAt) return false;
    if (welcomeCardEnabled && startAt === "start") return true;

    const isValid = startAtElementId !== undefined;

    // Clean up invalid startAt from URL to prevent confusion
    if (!isValid && globalThis.window !== undefined) {
      removeStartAtFromUrl(globalThis.window);
    }

    return isValid;
  }, [welcomeCardEnabled, startAtElementId, startAt]);

  // Choice answers are stored as labels, so a new click's answers take the language the survey continues in.
  const prefillLanguage = continuedResponse
    ? getContinuedLanguage(survey.languages, continuedResponse.language, languageCode)
    : languageCode;
  const prefillValue = getPrefillValue(survey, searchParams, prefillLanguage);
  // As the page opened: Restart takes them out of the URL, and the next response still counts them as seen, for
  // an embed that loads with the original link again.
  const [linkAnswers] = useState(() =>
    skipPrefilled && requestContinueKey ? getLinkAnswers(survey, searchParams) : undefined
  );
  const [autoFocus, setAutoFocus] = useState(false);

  // Enable autofocus only when not in iframe
  useEffect(() => {
    if (globalThis.self === globalThis.top) {
      // eslint-disable-next-line react/set-state-in-effect -- window.top is only readable on the client; the server renders without autofocus
      setAutoFocus(true);
    }
  }, []);

  // Extract ingestible Embedded Data from URL parameters.
  //
  // The allow-list is the survey's linked `ingested` rows (ENG-1843), which the legacy
  // `hiddenFields.fieldIds` is only derived from. `locked` fields are deliberately included: the
  // renderer's ingest contract drops their incoming values and logs why, and filtering them out here
  // would silence that diagnostic while duplicating a rule that already has one home.
  //
  // Keyed on the ids' contents, not the array identity, which changes on every parent render
  // (ENG-2366): the memo reads the ids back from the serialized key it depends on.
  const ingestedStorageKeysJson = JSON.stringify(getIngestedStorageKeys(survey));
  const hiddenFieldsRecord = useMemo(
    () => getHiddenFieldsFromSearchParams(JSON.parse(ingestedStorageKeysJson) as string[], searchParams),
    [searchParams, ingestedStorageKeysJson]
  );

  // The diagnostic is a side effect, so it belongs in an effect rather than in the memo above: a memo
  // body runs twice per mount under StrictMode, so this warning printed twice on every dev page load,
  // and it would re-run on any `searchParams` change even though what it reports depends only on the
  // survey. Keyed on whether the join was read, which is all it reports on.
  const hasEmbeddedFields = survey.embeddedFields !== undefined;
  useEffect(() => {
    warnOnMissingEmbeddedDataJoin(hasEmbeddedFields);
  }, [hasEmbeddedFields]);

  // Include verified email in hidden fields if available
  const getVerifiedEmail = useMemo<Record<string, string> | null>(() => {
    if (survey.isVerifyEmailEnabled && verifiedEmail) {
      return { verifiedEmail: verifiedEmail };
    }
    return null;
  }, [survey.isVerifyEmailEnabled, verifiedEmail]);

  const finishLater = useFinishLater({
    distributionId,
    inviteToken,
    requestContinueKey,
    continuedResponse,
    hiddenFieldsRecord: { ...hiddenFieldsRecord, ...getVerifiedEmail },
    onRestarted: () => removeParamsFromUrl(globalThis.window, getFirstOpeningParams(survey, searchParams)),
  });

  // Position label for the card the respondent is on, reported by the survey renderer and already
  // localized in the survey's active language (see SurveyBaseProps.onPageChange).
  const [pageLabel, setPageLabel] = useState<string | null>(null);
  const handlePageChange = useCallback((page: { index: number; total: number; label: string }) => {
    setPageLabel(page.label);
  }, []);

  const [offlineStatus, setOfflineStatus] = useState({
    isOnline: true,
    isSyncing: false,
    pendingSyncCount: 0,
  });
  const handleOfflineStatusChange = useCallback(
    (status: { isOnline: boolean; isSyncing: boolean; pendingSyncCount: number }) => {
      setOfflineStatus(status);
    },
    []
  );

  // Restart, in a preview: a new run mounts the survey again, so its rules before the first question run as
  // for a new respondent, in the language the reviewer is on.
  const [previewRun, setPreviewRun] = useState({ count: 0, languageCode });
  const handleResetSurvey = () =>
    setPreviewRun(({ count }) => ({ count: count + 1, languageCode: currentLanguageCode }));
  const jsSurvey = useMemo(() => toJsWorkspaceStateSurvey(survey), [survey]);
  const isCardless = styling.cardArrangement?.linkSurveys === "cardless";
  const hasLogo = hasVisibleSurveyLogo(styling, workspace.logo);
  // The kit's logo placement (ENG-7668): "On the card" hands the logo to the survey card. Embedded surveys
  // show no logo, as before.
  const cardLogo = isEmbed
    ? null
    : getSurveyCardLogo({
        placement: workspace.logoPlacement,
        styling,
        kitLogo: workspace.logo,
        isCardless,
        alt: t("workspace.surveys.edit.company_logo"),
      });

  // Determine text direction based on language code for logo positioning only
  // which checks both language code and survey content. This is only for logo UI positioning.
  const logoDir = useMemo(() => {
    return isRTLLanguage(jsSurvey, currentLanguageCode) ? "rtl" : "auto";
  }, [currentLanguageCode, jsSurvey]);

  // Keep the page lang/dir aligned with the survey's active language so the browser
  // and screen readers announce content in the right language, and RTL languages flip
  // direction (WCAG 3.1.1 / 1.3.2). Link surveys own their document; the embedded JS
  // widget never reaches this component, so host pages are never mutated.
  useEffect(() => {
    const html = document.documentElement;
    const previousLang = html.getAttribute("lang");
    const previousDir = html.getAttribute("dir");

    const tag = getSurveyLanguageTag(jsSurvey, currentLanguageCode);
    if (tag) html.setAttribute("lang", tag);
    html.setAttribute("dir", isRTLLanguage(jsSurvey, currentLanguageCode) ? "rtl" : "ltr");

    return () => {
      if (previousLang === null) html.removeAttribute("lang");
      else html.setAttribute("lang", previousLang);
      if (previousDir === null) html.removeAttribute("dir");
      else html.setAttribute("dir", previousDir);
    };
  }, [currentLanguageCode, jsSurvey]);

  // Give every page of the survey a title that says which page it is (WCAG 2.4.2). generateMetadata
  // cannot do this: the step lives in the renderer's state, which the server never sees.
  //
  // The base is the server-rendered title, captured once on mount, so the author's custom link
  // metadata title and the "| Formbricks" template are respected without reimplementing
  // getBasicSurveyMetadata's priority chain here. Restored on unmount for the same reason the
  // lang/dir effect restores: a client-side navigation away must not leave a stale title behind.
  //
  // Link surveys own their document. The embedded JS widget never reaches this component, so a host
  // page's title is never touched.
  const baseTitleRef = useRef<string | null>(null);
  useEffect(() => {
    baseTitleRef.current ??= document.title;
    const baseTitle = baseTitleRef.current;
    return () => {
      document.title = baseTitle;
    };
  }, []);

  useEffect(() => {
    if (baseTitleRef.current === null || !pageLabel) return;
    document.title = buildSurveyDocumentTitle(baseTitleRef.current, pageLabel);
  }, [pageLabel]);

  return (
    <>
      {/* Inject custom scripts for tracking/analytics (self-hosted only) */}
      {!IS_FORMBRICKS_CLOUD && !isPreview && (
        <CustomScriptsInjector
          workspaceScripts={workspace.customHeadScripts}
          surveyScripts={survey.customHeadScripts}
          scriptsMode={survey.customHeadScriptsMode}
        />
      )}
      <LinkSurveyWrapper
        workspace={workspace}
        surveyId={survey.id}
        isWelcomeCardEnabled={survey.welcomeCard.enabled}
        isPreview={isPreview}
        surveyType={survey.type}
        determineStyling={() => styling}
        handleResetSurvey={handleResetSurvey}
        isEmbed={isEmbed}
        publicDomain={publicDomain}
        IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
        IMPRINT_URL={IMPRINT_URL}
        PRIVACY_URL={PRIVACY_URL}
        TERMS_URL={TERMS_URL}
        isBrandingEnabled={workspace.linkSurveyBranding}
        dir={logoDir}>
        <SurveyInline
          key={previewRun.count}
          appUrl={publicDomain}
          workspaceId={survey.workspaceId}
          isPreviewMode={isPreview}
          isRedirectDisabled={isRedirectDisabled}
          survey={jsSurvey}
          styling={styling}
          customCss={customCss}
          creativeId={creativeId}
          distributionId={distributionId}
          requestContinueKey={requestContinueKey}
          linkAnswers={linkAnswers}
          applyLinkAnswers={applyLinkAnswers}
          rendererVersion={rendererVersion}
          languageCode={previewRun.count > 0 ? previewRun.languageCode : languageCode}
          onLanguageChange={setCurrentLanguageCode}
          onPageChange={handlePageChange}
          isBrandingEnabled={workspace.linkSurveyBranding}
          shouldResetQuestionId={false}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the @formbricks/surveys public prop, not the DOM attribute: the renderer focuses its first field imperatively, here only outside iframes
          autoFocus={autoFocus}
          prefillResponseData={prefillValue}
          skipPrefilled={skipPrefilled}
          responseCount={responseCount}
          startAtQuestionId={startAt && isStartAtValid ? (startAtElementId ?? startAt) : undefined}
          fullSizeCards={isEmbed}
          hiddenFieldsRecord={{
            ...(continuedEmbeddedData ?? hiddenFieldsRecord),
            ...getVerifiedEmail,
            ...inviteEmbeddedData,
          }}
          singleUseId={singleUseId}
          singleUseResponseId={singleUseResponseId}
          pinAuthToken={pinAuthToken}
          inviteToken={inviteToken}
          continuedResponse={continuedResponse}
          {...finishLater}
          getSetIsResponseSendingFinished={(_f: (value: boolean) => void) => {}}
          contactId={contactId}
          userId={userId}
          recaptchaSiteKey={recaptchaSiteKey}
          isSpamProtectionEnabled={isSpamProtectionEnabled}
          offlineSupport={offlineSupport}
          onOfflineStatusChange={offlineSupport ? handleOfflineStatusChange : undefined}
          showCardlessPreviewLogoSlot={isCardless && hasLogo}
          cardLogo={cardLogo}
        />
      </LinkSurveyWrapper>
      {offlineSupport && !isEmbed && (
        <OfflineAlert
          isOnline={offlineStatus.isOnline}
          isSyncing={offlineStatus.isSyncing}
          pendingSyncCount={offlineStatus.pendingSyncCount}
        />
      )}
    </>
  );
};
