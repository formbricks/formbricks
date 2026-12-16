"use client";

import { MotionConfig } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TRendererCustomCss } from "@formbricks/types/custom-css";
import { resolveOverlayAppearance } from "@formbricks/types/overlay";
import { getLinkSurveyCardMaxWidth } from "@formbricks/types/styling";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { TSurvey, TSurveyStyling } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { type TStylingAppearance } from "@/lib/styling/dark-mode";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import {
  getLinkSurveyLogoLayout,
  getPreviewLogoClassName,
  getSurveyCardLogo,
} from "@/modules/brand-kits/lib/logo-placement";
import type { TBrandKitLogoPlacement } from "@/modules/brand-kits/types";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { isRTLLanguage } from "@/modules/survey/link/lib/utils";
import { CardlessPreviewLogo } from "@/modules/ui/components/cardless-preview-logo";
import { ClientLogo } from "@/modules/ui/components/client-logo";
import { MediaBackground } from "@/modules/ui/components/media-background";
import { ResetProgressButton } from "@/modules/ui/components/reset-progress-button";
import { SurveyInline } from "@/modules/ui/components/survey";
import { Modal } from "./components/modal";
import { FullScreenFrame, FullScreenToggle, LanguageSelector } from "./components/preview-controls";
import { PreviewModeSwitches, PreviewWindowBar, getCollapseButton } from "./components/preview-frame";
import { StartScreenOutBanner } from "./components/start-screen-out-banner";
import { TestValuesControl, TestValuesStrip } from "./components/test-values-control";
import { usePreviewLanguage } from "./hooks/use-preview-language";
import { usePreviewTestValues } from "./hooks/use-preview-test-values";
import { PREVIEW_BOUNDARY_CLASS_NAME, previewBoundaryProps } from "./lib/containment";
import { INITIAL_FOLLOW_STATE, followActiveElement } from "./lib/follow-active-element";
import { restartsPreviewOnFinish } from "./lib/test-values";
import {
  type TPreviewType,
  getModalBackground,
  getPreviewBlockId,
  mirrorPlacementForDir,
  resolvePreviewType,
} from "./lib/utils";

interface PreviewSurveyProps {
  survey: TSurvey;
  elementId?: string | null;
  previewType?: TPreviewType;
  /** The workspace, with the look of the survey's brand kit, logo placement (ENG-7668) included. */
  workspace: TWorkspaceWithoutCustomCss & { logoPlacement?: TBrandKitLogoPlacement };
  languageCode: string;
  setLanguageCode?: (code: string) => void;
  locale?: TUserLocale;
  isSpamProtectionAllowed: boolean;
  publicDomain: string;
  /** Dark only applies to app surveys; link previews stay light (D4). */
  appearance?: TStylingAppearance;
  /** Shows the sun / moon switch next to the device toggle when set. */
  onAppearanceChange?: (appearance: TStylingAppearance) => void;
  /**
   * Compiled workspace + survey custom CSS to preview (ENG-3552): the editor's validated draft. Passed
   * straight to the renderer, which applies CSS from this prop only — never from `survey`.
   */
  customCss?: TRendererCustomCss;
  /**
   * The rule before the first question that screened the preview out, as one line ("If @panel_id is
   * not set → …"), for the banner that explains the ending (ENG-6969 T13 ①). The survey editor says
   * how a rule reads; without it, no banner.
   */
  describeStartRule?: (rule: TSurveyBlockLogic, survey: TSurvey) => string;
  /** Hides the preview (the survey editor's collapsible preview column); shows its button when set. */
  onCollapse?: () => void;
}

let surveyNameTemp: string;
let setBlockId = (_: string) => {};

export const PreviewSurvey = ({
  elementId,
  survey,
  previewType,
  workspace,
  languageCode,
  setLanguageCode,
  locale,
  isSpamProtectionAllowed,
  publicDomain,
  appearance = "light",
  onAppearanceChange,
  customCss,
  describeStartRule,
  onCollapse,
}: Readonly<PreviewSurveyProps>) => {
  // Both callers hand over a survey that already carries its `embeddedFields`: the editor's working
  // copy is rows-native (ENG-2628), and the templates gallery builds its never-written survey through
  // `getTemplatePreviewSurvey`, which adapts the preset's legacy keys at that boundary (ENG-2404).
  const jsSurvey = useMemo(() => toJsWorkspaceStateSurvey(survey), [survey]);
  const jsLinkSurvey = useMemo(() => toJsWorkspaceStateSurvey({ ...survey, type: "link" }), [survey]);

  const [isModalOpen, setIsModalOpen] = useState(true);
  const [isFullScreenPreview, setIsFullScreenPreview] = useState(false);
  const { t } = useTranslation();
  const [appSetupCompleted, setAppSetupCompleted] = useState(false);

  const [previewMode, setPreviewMode] = useState("desktop");

  const {
    testValues,
    setTestValues,
    testValueFields,
    testValueEntries,
    previewPageUrl,
    hiddenFieldsRecord,
    clearTestValues,
    setPreviewRun,
    previewStartKey,
    testValuesOpenRequest,
    hasFollowedQuestion,
    setHasFollowedQuestion,
    startScreenOutSummary,
    openTestValuesForScreenOut,
  } = usePreviewTestValues({ survey, jsSurvey, languageCode, describeStartRule });
  const renderScreenOutBanner = (className?: string) =>
    startScreenOutSummary && !hasFollowedQuestion ? (
      <StartScreenOutBanner
        ruleSummary={startScreenOutSummary}
        onSetTestValues={openTestValuesForScreenOut}
        className={className}
      />
    ) : null;
  const ContentRef = useRef<HTMLDivElement | null>(null);
  const { workspaceOverwrites } = survey || {};

  const { placement: surveyPlacement } = workspaceOverwrites ?? {};
  const { clickOutsideClose: surveyClickOutsideClose } = workspaceOverwrites ?? {};

  const {
    enabledLanguages,
    showLanguageSelector,
    previewLanguageCode,
    setActiveLanguageCode,
    handleChromeLanguageChange,
  } = usePreviewLanguage({ languages: survey.languages, languageCode, setLanguageCode });

  const placement = mirrorPlacementForDir(
    surveyPlacement ?? workspace.placement,
    isRTLLanguage(jsSurvey, previewLanguageCode) ? "rtl" : "ltr"
  );
  const {
    overlay,
    color: overlayColor,
    opacity: overlayOpacity,
  } = resolveOverlayAppearance(workspaceOverwrites, workspace);
  const clickOutsideClose = surveyClickOutsideClose ?? workspace.clickOutsideClose;

  const styling: TSurveyStyling | TWorkspaceStyling = useMemo(
    () =>
      resolveSurveyLook({ kit: { styling: workspace.styling }, survey: { styling: survey.styling } }).styling,
    [workspace.styling, survey.styling]
  );

  // Page font (ENG-3864): the app survey takes the font of the page around it, here the editor's.
  const pageFont = (styling.pageFont ?? workspace.styling.pageFont) === true;

  const isCardless = styling.cardArrangement?.linkSurveys === "cardless";
  // The mock modal paints its own card color around the survey, so it has to follow the dark palette.
  const modalBackground = getModalBackground(appearance, styling);
  const linkSurveyCardMaxWidth = getLinkSurveyCardMaxWidth(styling.linkSurveyCardWidth);
  // The kit's logo placement (ENG-7668), also for a logo set by the survey's own styling.
  const logoLayout = getLinkSurveyLogoLayout(workspace.logoPlacement, { isCardless });
  const cardLogo = getSurveyCardLogo({
    placement: workspace.logoPlacement,
    styling,
    kitLogo: workspace.logo,
    isCardless,
    alt: t("workspace.surveys.edit.company_logo"),
  });

  const updateElementId = useCallback(
    (newElementId: string) => {
      const blockId = getPreviewBlockId(
        { welcomeCardEnabled: survey.welcomeCard.enabled, blocks: survey.blocks, endings: survey.endings },
        newElementId
      );
      if (blockId) setBlockId(blockId);
    },
    [survey.welcomeCard.enabled, survey.blocks, survey.endings]
  );

  // The preview follows the question the author works on, but opens like the live survey: the
  // question the editor activates by itself is not followed, so the rules before the first question
  // and the welcome card decide the first card here too (ENG-6932, see `followActiveElement`).
  const followStateRef = useRef(INITIAL_FOLLOW_STATE);
  useEffect(() => {
    const { state, follow } = followActiveElement(followStateRef.current, elementId ?? null);
    followStateRef.current = state;
    if (follow && elementId) {
      updateElementId(elementId);
      setHasFollowedQuestion(true);
    }
  }, [elementId, updateElementId, setHasFollowedQuestion]);

  // "Restart with these values" always restarts (ENG-7029): values equal to the current ones leave the
  // start key as it was, so the run is bumped too. Both updates land in one render: one remount. The
  // restart opens like the live survey, so the question the author picked is no longer followed (a
  // frame switch would bring it back); the last active question stays the baseline for the next pick.
  const applyTestValues = (values: Record<string, string>) => {
    setTestValues(values);
    setPreviewRun((run) => run + 1);
    followStateRef.current = { ...followStateRef.current, picked: false };
  };

  const onFinished = () => {
    // close modal if there are no elements left, then start over: a remount runs the rules before the
    // first question and the first page's show-if again, as the live survey does for a new respondent.
    if (restartsPreviewOnFinish(survey)) {
      setIsModalOpen(false);
      setTimeout(() => {
        setPreviewRun((run) => run + 1);
        setIsModalOpen(true);
      }, 500);
    }
  };

  // this useEffect is for refreshing the survey preview only if user is switching between templates on survey templates page and hence we are checking for survey.id === "someUniqeId1" which is a common Id for all templates
  useEffect(() => {
    if (survey.name !== surveyNameTemp && survey.id === "someUniqueId1") {
      resetProgress();
      surveyNameTemp = survey.name;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh preview only when `survey` changes; resetProgress is recreated each render, so depending on it would re-run every render
  }, [survey]);

  const resetProgress = () => {
    // A restart runs the rules before the first question again, so the banner may apply again.
    setHasFollowedQuestion(false);
    const storePreviewMode = previewMode;
    setPreviewMode("null");
    setTimeout(() => {
      setPreviewMode(storePreviewMode);
    }, 10);

    if (survey.welcomeCard.enabled) {
      setBlockId("start");
    } else if (survey.blocks[0]) {
      setBlockId(survey.blocks[0].id);
    }
  };

  useEffect(() => {
    if (workspace) {
      setAppSetupCompleted(workspace.appSetupCompleted);
    }
  }, [workspace]);

  const isSpamProtectionEnabled = useMemo(() => {
    return isSpamProtectionAllowed && survey.recaptcha?.enabled;
  }, [survey.recaptcha?.enabled, isSpamProtectionAllowed]);

  const handlePreviewModalClose = () => {
    setIsModalOpen(false);
    setTimeout(() => {
      setIsModalOpen(true);
      resetProgress();
    }, 1000);
  };

  if (!previewType && !elementId) {
    return <></>;
  }
  previewType = resolvePreviewType(previewType, appSetupCompleted);

  const handlePreviewModeChange = (mode: "mobile" | "desktop") => {
    setPreviewMode(mode);
    requestAnimationFrame(() => {
      if (elementId && followStateRef.current.picked) {
        updateElementId(elementId);
      }
    });
  };

  const registerSetBlockId = (f: (value: string) => void) => {
    setBlockId = f;
  };

  /** The app survey in the mock modal, as the widget shows it on a page. */
  const renderAppSurveyModal = (mode: "mobile" | "desktop") => (
    <Modal
      isOpen={isModalOpen}
      placement={placement}
      previewMode={mode}
      overlay={overlay}
      overlayColor={overlayColor}
      overlayOpacity={overlayOpacity}
      clickOutsideClose={clickOutsideClose}
      borderRadius={styling.roundness ?? 8}
      background={modalBackground}>
      <SurveyInline
        key={previewStartKey}
        hiddenFieldsRecord={hiddenFieldsRecord}
        previewPageUrl={previewPageUrl}
        appUrl={publicDomain}
        isPreviewMode={true}
        // The preview restarts when a rule before the first question changes; a card focusing itself then
        // would take focus from the editor field being typed in. Cards focus once the author clicks Next or Back.
        autoFocus={false}
        customCss={customCss}
        survey={jsSurvey}
        appearance={appearance}
        isBrandingEnabled={workspace.inAppSurveyBranding}
        isRedirectDisabled={true}
        languageCode={previewLanguageCode}
        styling={styling}
        pageFont={pageFont}
        isCardBorderVisible={!styling.highlightBorderColor?.light}
        onClose={handlePreviewModalClose}
        getSetBlockId={registerSetBlockId}
        onFinished={onFinished}
        onLanguageChange={setActiveLanguageCode}
        placement={placement}
        isSpamProtectionEnabled={isSpamProtectionEnabled}
      />
    </Modal>
  );

  /** The link survey's logo and card; `cardClassName` is the card's look when it is not cardless. */
  const renderLinkSurveyCard = (cardClassName: string) => (
    <>
      {!styling.isLogoHidden && !isCardless && !logoLayout.onCard && (
        <div className={cn("absolute", getPreviewLogoClassName(logoLayout.align))}>
          <ClientLogo
            workspaceLogo={workspace.logo}
            surveyLogo={styling.logo}
            previewSurvey
            // In flow, so the wrapper takes the logo's width and center or end alignment lands right.
            position="inline"
          />
        </div>
      )}
      <div
        className={cn("w-full", isCardless ? "flex min-h-0 w-full flex-1 flex-col" : cardClassName)}
        style={isCardless ? undefined : { maxWidth: linkSurveyCardMaxWidth }}>
        <div className={cn("flex min-h-0 w-full flex-1 flex-col", !isCardless && "justify-center")}>
          <SurveyInline
            key={previewStartKey}
            hiddenFieldsRecord={hiddenFieldsRecord}
            previewPageUrl={previewPageUrl}
            appUrl={publicDomain}
            isPreviewMode={true}
            // The preview restarts when a rule before the first question changes; a card focusing itself then
            // would take focus from the editor field being typed in. Cards focus once the author clicks Next or Back.
            autoFocus={false}
            customCss={customCss}
            isBrandingEnabled={workspace.linkSurveyBranding}
            survey={jsLinkSurvey}
            isRedirectDisabled={true}
            languageCode={previewLanguageCode}
            onLanguageChange={setActiveLanguageCode}
            responseCount={42}
            styling={styling}
            showCardlessPreviewLogoSlot={!styling.isLogoHidden}
            cardLogo={cardLogo}
            getSetBlockId={registerSetBlockId}
            isSpamProtectionEnabled={isSpamProtectionEnabled}
          />
        </div>
      </div>
    </>
  );

  const renderLanguageSelector = () =>
    showLanguageSelector && (
      <LanguageSelector
        languages={enabledLanguages}
        languageCode={previewLanguageCode}
        setLanguageCode={handleChromeLanguageChange}
        locale={locale}
      />
    );

  const renderTestValuesControl = () => (
    <TestValuesControl
      fields={testValueFields}
      values={testValues}
      activeCount={testValueEntries.length}
      onApply={applyTestValues}
      openRequest={testValuesOpenRequest}
    />
  );

  const collapseButton = getCollapseButton(onCollapse, () => setIsFullScreenPreview(false));

  const renderMobilePreview = () => (
    <>
      <div className="absolute top-0 left-0 m-2 flex items-center gap-1">
        {collapseButton}
        <p className="rounded-sm bg-slate-100 px-2 py-1 text-xs text-slate-600">{t("common.preview")}</p>
      </div>
      <div className="absolute top-0 right-0 m-2 flex items-center gap-1">
        {renderLanguageSelector()}
        {renderTestValuesControl()}
        <ResetProgressButton onClick={resetProgress} />
      </div>
      <div className="absolute inset-x-2 top-10 z-20 flex flex-col gap-1">
        <TestValuesStrip
          entries={testValueEntries}
          onClear={clearTestValues}
          className="w-auto rounded-md border"
        />
        {renderScreenOutBanner("w-auto rounded-md border")}
      </div>
      <MediaBackground
        surveyType={survey.type}
        styling={styling}
        ContentRef={ContentRef as React.RefObject<HTMLDivElement>}
        isMobilePreview
        useNaturalHeight={isCardless}>
        {previewType === "modal" ? (
          renderAppSurveyModal("mobile")
        ) : (
          <div
            {...previewBoundaryProps}
            className={cn(
              "flex h-full w-full flex-col px-1",
              PREVIEW_BOUNDARY_CLASS_NAME,
              isCardless ? "min-h-0 overflow-hidden" : "justify-center"
            )}>
            {renderLinkSurveyCard("z-10 mx-auto rounded-lg border border-transparent")}
          </div>
        )}
      </MediaBackground>
    </>
  );

  const renderDesktopPreview = () => (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
      <PreviewWindowBar
        leading={collapseButton}
        title={previewType === "modal" ? t("workspace.surveys.edit.your_web_app") : t("common.preview")}>
        {renderLanguageSelector()}
        <FullScreenToggle
          isFullScreen={isFullScreenPreview}
          onToggle={() => setIsFullScreenPreview(!isFullScreenPreview)}
        />
        {renderTestValuesControl()}
        <ResetProgressButton onClick={resetProgress} />
      </PreviewWindowBar>

      <TestValuesStrip entries={testValueEntries} onClear={clearTestValues} />
      {renderScreenOutBanner()}

      {/* The trusted box the survey is contained in, below the chrome and its controls. */}
      <div
        {...previewBoundaryProps}
        className={cn("flex min-h-0 w-full flex-1 flex-col", PREVIEW_BOUNDARY_CLASS_NAME)}>
        {previewType === "modal" ? (
          renderAppSurveyModal("desktop")
        ) : (
          <MediaBackground
            surveyType={survey.type}
            styling={styling}
            ContentRef={ContentRef as React.RefObject<HTMLDivElement>}
            isEditorView
            useNaturalHeight={isCardless}>
            <div
              className={cn(
                "flex w-full justify-center",
                isCardless
                  ? "h-full min-h-0 flex-1 flex-col items-stretch overflow-hidden"
                  : "h-full items-center"
              )}>
              {renderLinkSurveyCard("z-0 mx-auto rounded-lg border-transparent")}
            </div>
          </MediaBackground>
        )}
      </div>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="flex h-full w-full flex-col items-center justify-items-center p-2 py-4"
        id="survey-preview">
        <FullScreenFrame isFullScreen={isFullScreenPreview}>
          {previewMode === "mobile" && renderMobilePreview()}
          {previewMode === "desktop" && renderDesktopPreview()}
        </FullScreenFrame>

        {isCardless && previewType !== "modal" && !styling.isLogoHidden && (
          <CardlessPreviewLogo
            workspaceLogo={workspace.logo}
            surveyLogo={styling.logo}
            mountKey={`${previewMode}-${survey.id}`}
            align={logoLayout.align}
          />
        )}

        <PreviewModeSwitches
          previewMode={previewMode === "mobile" || previewMode === "desktop" ? previewMode : null}
          onPreviewModeChange={handlePreviewModeChange}
          appearance={appearance}
          onAppearanceChange={onAppearanceChange}
        />
      </div>
    </MotionConfig>
  );
};

export { getPlacementStyle } from "./lib/utils";
