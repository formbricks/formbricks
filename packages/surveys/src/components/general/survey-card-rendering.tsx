import { type JSX } from "preact";
import { buildEmbeddedLookup } from "@formbricks/types/embedded-data-resolver";
import { getPipedOtherText, withPipedOtherOption } from "@formbricks/types/surveys/other-text-piping";
import { withOptionsShown } from "@formbricks/types/surveys/show-if";
import { BlockConditional } from "@/components/general/block-conditional";
import { CardLogo } from "@/components/general/card-logo";
import { EndingCard } from "@/components/general/ending-card";
import { ErrorComponent } from "@/components/general/error-component";
import { FormbricksBranding } from "@/components/general/formbricks-branding";
import { LanguageSwitch } from "@/components/general/language-switch";
import { ProgressBar } from "@/components/general/progress-bar";
import { ProgressSaved } from "@/components/general/progress-saved";
import { RecaptchaBranding } from "@/components/general/recaptcha-branding";
import { ResponseErrorComponent } from "@/components/general/response-error-component";
import { Subheader } from "@/components/general/subheader";
import {
  SURVEY_CLOSE_BUTTON_HEADLINE_CLEARANCE_CLASS_NAME,
  SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME,
  SURVEY_CLOSE_BUTTON_SCROLL_FADE_CLASS_NAME,
  SurveyCloseButton,
} from "@/components/general/survey-close-button";
import { WelcomeCard } from "@/components/general/welcome-card";
import { AutoCloseWrapper } from "@/components/wrappers/auto-close-wrapper";
import { CardlessSurveyLayout } from "@/components/wrappers/cardless-survey-layout";
import { StackedCardsContainer } from "@/components/wrappers/stacked-cards-container";
import { getPageAnswers, getPageVisibility } from "@/lib/block-flow";
import { getCardStartsWithMedia } from "@/lib/card-header";
import { getLocalizedValue } from "@/lib/i18n";
import { getI18nLanguage } from "@/lib/i18n-utils";
import { parseRecallInformation, replaceRecallInfo } from "@/lib/recall";
import { getPageChoiceIds } from "@/lib/response-provenance";
import { SURVEY_INSTRUCTIONS_ID, hasSurveyInstructions } from "@/lib/survey-page";
import { cn } from "@/lib/utils";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { TRenderSurveyCardsInputs } from "./survey-card-rendering-types";
import { getHoverColor } from "./survey-state-helpers";

export function renderSurveyCards(inputs: TRenderSurveyCardsInputs) {
  const {
    isPreviewMode,
    styling,
    isBrandingEnabled,
    onClose,
    onOpenExternalURL,
    isRedirectDisabled,
    prefillResponseData,
    skipPrefilled,
    responseCount,
    shouldResetQuestionId,
    fullSizeCards,
    restart,
    restartDeletesAnswers,
    hasUnsentAnswers,
    isRestarting,
    isSpamProtectionEnabled,
    dir,
    setDir,
    placement,
    showCardlessPreviewLogoSlot,
    cardLogo,
    embedded,
    hasInteracted,
    setHasInteracted,
    localSurvey,
    currentVariables,
    offlinePersistEnabled,
    signatureDrafts,
    blockId,
    setBlockId,
    responseQueue,
    questions,
    autoFocusEnabled,
    hasUserNavigatedRef,
    errorType,
    showError,
    isRetrying,
    isResponseSendingFinished,
    isSurveyFinished,
    selectedLanguage,
    setSelectedLanguage,
    loadingElement,
    history,
    entryBlockId,
    isNavigatingBackRef,
    responseData,
    responseProvenance,
    ttc,
    setTtc,
    isOnline,
    cardArrangement,
    isCardless,
    linkSurveyCardMaxWidth,
    contentRef,
    showProgressBar,
    getShowSurveyCloseButton,
    getShowLanguageSwitch,
    onFileUpload,
    onChange,
    reservedValues,
    recallValues,
    endingRecallValues,
    onSubmit,
    onBack,
    retryResponse,
  } = inputs;
  // Drawn without a card of its own, so without an inner scroll area either: the page, or the caller's
  // frame for an embedded survey, scrolls instead.
  const isFrameless = isCardless || embedded;
  // The close button row an error card shows outside link surveys; an embedded survey's caller owns it.
  const renderErrorCloseRow = (): JSX.Element | null =>
    localSurvey.type !== "link" && !embedded ? (
      <div className="bg-survey-bg relative w-full">
        <div className={cn("flex w-full items-center justify-end", SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME)}>
          <SurveyCloseButton
            onClose={onClose}
            hoverColor={getHoverColor(styling)}
            borderRadius={styling.roundness ?? 8}
          />
        </div>
      </div>
    ) : null;

  // The card a response error replaces the page with, or undefined for an error type with none.
  const renderErrorCard = (): JSX.Element | undefined => {
    switch (errorType) {
      case TResponseErrorCodesEnum.ResponseSendingError:
        return (
          <>
            {renderErrorCloseRow()}
            <ResponseErrorComponent
              responseData={responseQueue?.getUnsentData() ?? responseData}
              questions={questions}
              onRetry={retryResponse}
              isRetrying={isRetrying}
              embedded={embedded}
            />
          </>
        );
      case TResponseErrorCodesEnum.RecaptchaError:
      case TResponseErrorCodesEnum.InvalidDeviceError:
      case TResponseErrorCodesEnum.ResponseAlreadyCompleted:
      case TResponseErrorCodesEnum.ResponseSendingErrorPermanent:
      case TResponseErrorCodesEnum.SurveyClosed:
        return (
          <>
            {renderErrorCloseRow()}
            <ErrorComponent errorType={errorType} embedded={embedded} />
          </>
        );
    }
    return undefined;
  };

  const dayFirstLocale = getI18nLanguage(selectedLanguage, localSurvey.languages);

  // The welcome card, the ending card or the block a card shows.
  const renderCardBody = (blockIdx: number, offset: number) => {
    if (blockIdx === -1) {
      return (
        <WelcomeCard
          key="start"
          headline={localSurvey.welcomeCard.headline}
          subheader={localSurvey.welcomeCard.subheader}
          fileUrl={localSurvey.welcomeCard.fileUrl}
          videoUrl={localSurvey.welcomeCard.videoUrl}
          buttonLabel={localSurvey.welcomeCard.buttonLabel}
          onSubmit={(data, submittedTtc) => onSubmit("start", data, submittedTtc)}
          survey={localSurvey}
          languageCode={selectedLanguage}
          responseCount={responseCount}
          autoFocusEnabled={autoFocusEnabled || hasUserNavigatedRef.current}
          isCurrent={offset === 0}
          responseData={recallValues}
          variablesData={currentVariables}
          isPreviewMode={isPreviewMode}
          fullSizeCards={fullSizeCards}
          isCardless={isFrameless}
        />
      );
    } else if (blockIdx >= localSurvey.blocks.length) {
      const endingCard = localSurvey.endings.find((ending) => {
        return ending.id === blockId;
      });
      if (endingCard) {
        return (
          <EndingCard
            survey={localSurvey}
            endingCard={endingCard}
            isRedirectDisabled={isRedirectDisabled}
            autoFocusEnabled={autoFocusEnabled || hasUserNavigatedRef.current}
            isCurrent={offset === 0}
            languageCode={selectedLanguage}
            isResponseSendingFinished={isResponseSendingFinished}
            responseData={endingRecallValues}
            variablesData={currentVariables}
            onOpenExternalURL={onOpenExternalURL}
            isPreviewMode={isPreviewMode}
            fullSizeCards={fullSizeCards}
            isCardless={isFrameless}
            isOfflineWithPending={offlinePersistEnabled && !isOnline && isSurveyFinished}
          />
        );
      }
      return undefined;
    } else {
      const block = localSurvey.blocks[blockIdx];
      // Re-evaluated on every render, so a question appears or hides as the answers above it change,
      // and its options are filtered live (ENG-6937).
      const pageVisibility = getPageVisibility({
        survey: localSurvey,
        blockId: block?.id ?? "",
        responseData,
        variables: currentVariables,
        selectedLanguage,
        reservedFieldValues: reservedValues,
      });
      const { visibleElementIds, optionsNotShown } = pageVisibility;
      // The page shows its answers as rewritten (options no longer offered dropped, piped Other text
      // brought up to date); recall on the page reads the same answers, so it never shows the stale one.
      const pageAnswers = getPageAnswers(responseData, pageVisibility);
      const pageRecallValues =
        pageAnswers === responseData
          ? recallValues
          : buildEmbeddedLookup(localSurvey, reservedValues, pageAnswers);
      return (
        Boolean(block) && (
          <BlockConditional
            surveyLanguages={localSurvey.languages}
            key={block.id}
            surveyId={localSurvey.id}
            block={{
              ...block,
              elements: block.elements.map((element) => {
                const shown = withOptionsShown(
                  parseRecallInformation(
                    element,
                    selectedLanguage,
                    pageRecallValues,
                    currentVariables,
                    dayFirstLocale
                  ),
                  optionsNotShown[element.id]
                );
                // ENG-7427: "Other" shows the text typed into an earlier question's "Other", ready to pick.
                // The text is checked against every option, hidden ones included, so it never stands in
                // for an authored option.
                if (!("choices" in shown)) return shown;
                return withPipedOtherOption(
                  shown,
                  getPipedOtherText(localSurvey.blocks, element, pageVisibility.data, selectedLanguage)
                );
              }),
            }}
            value={pageAnswers}
            choiceIds={getPageChoiceIds(
              responseData,
              pageVisibility,
              localSurvey.blocks,
              selectedLanguage,
              responseProvenance.forAnswers(responseData)
            )}
            onChange={onChange}
            onSubmit={(data, submittedTtc) => onSubmit(block.id, data, submittedTtc)}
            onBack={() => onBack(block.id)}
            ttc={ttc}
            setTtc={setTtc}
            onFileUpload={onFileUpload}
            isFirstBlock={
              block.id === localSurvey.blocks[0]?.id || (history.length === 0 && block.id === entryBlockId)
            }
            visibleElementIds={visibleElementIds}
            skipPrefilled={skipPrefilled && !isNavigatingBackRef.current}
            prefilledResponseData={offset === 0 ? prefillResponseData : undefined}
            isLastBlock={block.id === localSurvey.blocks[localSurvey.blocks.length - 1].id}
            languageCode={selectedLanguage}
            autoFocusEnabled={autoFocusEnabled}
            shouldFocusOnMount={offset === 0 && (autoFocusEnabled || hasUserNavigatedRef.current)}
            isBackButtonHidden={localSurvey.isBackButtonHidden}
            isAutoProgressingEnabled={localSurvey.isAutoProgressingEnabled}
            onOpenExternalURL={onOpenExternalURL}
            dir={dir}
            fullSizeCards={fullSizeCards}
            isCardless={isFrameless}
            signatureDrafts={signatureDrafts}
          />
        )
      );
    }
  };

  // The progress bar, language switch and close button above a card's content.
  const renderCardTopBar = (
    isLanguageSwitchVisible: boolean | null,
    isCloseButtonVisible: boolean,
    isCloseButtonBesideContent: boolean
  ): JSX.Element | null => {
    if (!((!isCardless && showProgressBar) || isLanguageSwitchVisible || isCloseButtonVisible)) return null;
    return (
      <div className="flex w-full flex-col items-end">
        {!isCardless && showProgressBar ? <ProgressBar survey={localSurvey} blockId={blockId} /> : null}

        {isCloseButtonVisible || isLanguageSwitchVisible ? (
          <div
            className={cn(
              isCloseButtonBesideContent ? "absolute end-0 w-fit" : "relative w-full",
              // Below the progress bar (h-2) when there is one.
              isCloseButtonBesideContent && !isCardless && showProgressBar && "top-2",
              isCloseButtonBesideContent && (isCardless || !showProgressBar) && "top-0"
            )}>
            <div
              className={cn(
                "flex w-full items-center justify-end",
                isCloseButtonVisible ? SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME : "h-8"
              )}>
              {isLanguageSwitchVisible && (
                <LanguageSwitch
                  survey={localSurvey}
                  surveyLanguages={localSurvey.languages}
                  selectedLanguageCode={selectedLanguage}
                  setSelectedLanguageCode={setSelectedLanguage}
                  hoverColor={getHoverColor(styling)}
                  borderRadius={styling.roundness ?? 8}
                  setDir={setDir}
                  dir={dir}
                />
              )}
              {isLanguageSwitchVisible && isCloseButtonVisible && (
                <div aria-hidden="true" className="z-1001 h-5 w-px bg-slate-200" />
              )}

              {isCloseButtonVisible && (
                <SurveyCloseButton
                  onClose={onClose}
                  hoverColor={getHoverColor(styling)}
                  borderRadius={styling.roundness ?? 8}
                />
              )}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  // The branding row below a card's content, which is also the card's bottom padding. An embedded
  // survey has no card to pad, so it only draws the row when there is something to show.
  const renderCardBranding = (
    blockIdx: number,
    offset: number,
    hasTopBarControls: boolean
  ): JSX.Element | null => {
    // From the second page on: a page was submitted, not only the welcome card.
    const hasProgressLine =
      restart &&
      offset === 0 &&
      blockIdx >= 0 &&
      blockIdx < localSurvey.blocks.length &&
      history.some((cardId) => cardId !== "start");
    if (embedded && !isBrandingEnabled && !isSpamProtectionEnabled && !hasProgressLine) return null;
    return (
      <div className={cn("flex flex-col justify-center gap-2", hasTopBarControls ? "p-2" : "p-3")}>
        {hasProgressLine ? (
          <ProgressSaved
            onRestart={restart}
            isSaving={hasUnsentAnswers}
            hasOwnSurface={isCardless}
            deletesAnswers={restartDeletesAnswers}
          />
        ) : null}
        {isBrandingEnabled ? <FormbricksBranding /> : null}
        {isSpamProtectionEnabled ? <RecaptchaBranding /> : null}
      </div>
    );
  };

  const getCardContent = (blockIdx: number, offset: number): JSX.Element | undefined => {
    if (showError) {
      const errorCard = renderErrorCard();
      if (errorCard) return errorCard;
    }

    const isLanguageSwitchVisible = getShowLanguageSwitch(offset);
    const isCloseButtonVisible = getShowSurveyCloseButton(offset);
    // The close button floats in the corner beside the question instead of taking a row of its own.
    // It keeps the row when the language switch shares it (the switch's width follows the language
    // name) and when the card opens with media it would cover.
    const isCloseButtonBesideContent =
      isCloseButtonVisible && !isLanguageSwitchVisible && !getCardStartsWithMedia(localSurvey, blockId);

    return (
      <AutoCloseWrapper
        survey={localSurvey}
        disabled={embedded}
        onClose={onClose}
        questionIdx={blockIdx} // Now tracks block index, not question index
        hasInteracted={hasInteracted}
        setHasInteracted={setHasInteracted}>
        <div
          // No background of its own: the card wrapper around it (the `card` styling hook) already
          // paints bg-survey-bg, and a second fill here would cover a background set on that hook.
          className={cn(
            "no-scrollbar flex w-full flex-col justify-between transition-opacity duration-1000 ease-in-out",
            // Frameless: nothing to clip to, and clipping would cut the focus rings at the edges.
            isFrameless ? "" : "h-full overflow-hidden",
            offset === 0 || cardArrangement === "simple" || isCardless ? "opacity-100" : "opacity-0"
          )}>
          <div className={cn("relative")}>
            {renderCardTopBar(isLanguageSwitchVisible, isCloseButtonVisible, isCloseButtonBesideContent)}
            {offset === 0 && !isFrameless && cardLogo?.url ? <CardLogo logo={cardLogo} /> : null}
            <div
              ref={contentRef}
              // An answer sent while the host restarts would end up in the response it just emptied.
              inert={isRestarting}
              className={cn(
                loadingElement ? "animate-pulse opacity-60" : "",
                fullSizeCards ? "" : "my-auto",
                // The inner scroll area's top padding is gone with the card; keep the gap to the bar.
                embedded && showProgressBar && "pt-4",
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_HEADLINE_CLEARANCE_CLASS_NAME,
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_SCROLL_FADE_CLASS_NAME
              )}>
              {renderCardBody(blockIdx, offset)}
            </div>

            {renderCardBranding(blockIdx, offset, Boolean(isCloseButtonVisible || isLanguageSwitchVisible))}
          </div>
        </div>
      </AutoCloseWrapper>
    );
  };

  // Keep an enabled welcome card's subheader available to screen readers on every page (VPAT 2.4.2).
  // A disabled card can retain text the survey owner never chose to show.
  // Render once outside getCardContent so stacked cards share a single target for the form's
  // aria-describedby in SurveyContainer.
  const instructions = hasSurveyInstructions(localSurvey) ? (
    <div id={SURVEY_INSTRUCTIONS_ID} className="sr-only">
      <Subheader
        subheader={replaceRecallInfo(
          getLocalizedValue(localSurvey.welcomeCard.subheader, selectedLanguage),
          // The same lookup the visible welcome card recalls from, so a reserved token like
          // `#recall:url#` resolves here too instead of staying literal.
          recallValues,
          currentVariables,
          selectedLanguage,
          "rich",
          dayFirstLocale
        )}
      />
    </div>
  ) : null;

  const stackedCardsContainer = (
    <StackedCardsContainer
      cardArrangement={cardArrangement}
      currentBlockId={blockId}
      getCardContent={getCardContent}
      survey={localSurvey}
      styling={styling}
      setBlockId={setBlockId}
      shouldResetBlockId={shouldResetQuestionId}
      fullSizeCards={fullSizeCards}
      placement={placement}
      hasError={showError}
      embedded={embedded}
    />
  );

  if (isCardless) {
    return (
      <CardlessSurveyLayout
        survey={localSurvey}
        blockId={blockId}
        styling={styling}
        showProgressBar={showProgressBar}
        isPreviewMode={isPreviewMode}
        showCardlessPreviewLogoSlot={showCardlessPreviewLogoSlot}
        linkSurveyCardMaxWidth={linkSurveyCardMaxWidth}>
        <>
          {instructions}
          {stackedCardsContainer}
        </>
      </CardlessSurveyLayout>
    );
  }

  return (
    <>
      {instructions}
      {stackedCardsContainer}
    </>
  );
}
