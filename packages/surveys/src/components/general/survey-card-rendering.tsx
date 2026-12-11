import { type JSX } from "preact";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { buildEmbeddedLookup } from "@formbricks/types/embedded-data-resolver";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { TJsFileUploadParams, type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { TUploadFileConfig } from "@formbricks/types/storage";
import { getPipedOtherText, withPipedOtherOption } from "@formbricks/types/surveys/other-text-piping";
import { withOptionsShown } from "@formbricks/types/surveys/show-if";
import { BlockConditional } from "@/components/general/block-conditional";
import { CardLogo } from "@/components/general/card-logo";
import { EndingCard } from "@/components/general/ending-card";
import { ErrorComponent } from "@/components/general/error-component";
import { FormbricksBranding } from "@/components/general/formbricks-branding";
import { LanguageSwitch } from "@/components/general/language-switch";
import { ProgressBar } from "@/components/general/progress-bar";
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
import { useResponseProvenance } from "@/lib/response-provenance";
import { ResponseQueue } from "@/lib/response-queue";
import { SURVEY_INSTRUCTIONS_ID, hasSurveyInstructions } from "@/lib/survey-page";
import { cn } from "@/lib/utils";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { createSurveyNavigationActions } from "./survey-navigation-actions";
import type { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import type { useSurveyRecallValues } from "./survey-recall-values";
import type { useSurveyResponseActions } from "./survey-response-actions";
import type { MutableRef } from "./survey-runtime-types";
import type { useSurveyStartState } from "./survey-start-state";
import { getHoverColor } from "./survey-state-helpers";

type TRenderSurveyCardsInputs = Readonly<{
  readonly isPreviewMode: Exclude<SurveyContainerProps["isPreviewMode"], undefined>;
  readonly styling: SurveyContainerProps["styling"];
  readonly isBrandingEnabled: SurveyContainerProps["isBrandingEnabled"];
  readonly onClose: SurveyContainerProps["onClose"];
  readonly onOpenExternalURL: SurveyContainerProps["onOpenExternalURL"];
  readonly isRedirectDisabled: Exclude<SurveyContainerProps["isRedirectDisabled"], undefined>;
  readonly prefillResponseData: SurveyContainerProps["prefillResponseData"];
  readonly skipPrefilled: SurveyContainerProps["skipPrefilled"];
  readonly responseCount: SurveyContainerProps["responseCount"];
  readonly shouldResetQuestionId: SurveyContainerProps["shouldResetQuestionId"];
  readonly fullSizeCards: Exclude<SurveyContainerProps["fullSizeCards"], undefined>;
  readonly continuedResponse: SurveyContainerProps["continuedResponse"];
  readonly isSpamProtectionEnabled: SurveyContainerProps["isSpamProtectionEnabled"];
  readonly dir: Exclude<SurveyContainerProps["dir"], undefined>;
  readonly setDir: SurveyContainerProps["setDir"];
  readonly placement: SurveyContainerProps["placement"];
  readonly showCardlessPreviewLogoSlot: Exclude<
    SurveyContainerProps["showCardlessPreviewLogoSlot"],
    undefined
  >;
  readonly cardLogo: SurveyContainerProps["cardLogo"];
  readonly hasInteracted: boolean;
  readonly setHasInteracted: Dispatch<StateUpdater<boolean>>;
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly currentVariables: ReturnType<typeof useSurveyStartState>["currentVariables"];
  readonly offlinePersistEnabled: ReturnType<typeof useSurveyStartState>["offlinePersistEnabled"];
  readonly signatureDrafts: ReturnType<typeof useSurveyDisplaySession>["signatureDrafts"];
  readonly blockId: ReturnType<typeof useSurveyDisplaySession>["blockId"];
  readonly setBlockId: ReturnType<typeof useSurveyDisplaySession>["setBlockId"];
  readonly responseQueue: ResponseQueue | null;
  readonly questions: ReturnType<typeof useSurveyQuestionConfiguration>["questions"];
  readonly autoFocusEnabled: boolean;
  readonly hasUserNavigatedRef: MutableRef<boolean>;
  readonly errorType: ReturnType<typeof useSurveyInteractionState>["errorType"];
  readonly showError: ReturnType<typeof useSurveyInteractionState>["showError"];
  readonly isRetrying: ReturnType<typeof useSurveyInteractionState>["isRetrying"];
  readonly isResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["isResponseSendingFinished"];
  readonly isSurveyFinished: ReturnType<typeof useSurveyInteractionState>["isSurveyFinished"];
  readonly selectedLanguage: ReturnType<typeof useSurveyInteractionState>["selectedLanguage"];
  readonly setSelectedLanguage: ReturnType<typeof useSurveyInteractionState>["setSelectedLanguage"];
  readonly loadingElement: ReturnType<typeof useSurveyInteractionState>["loadingElement"];
  readonly history: string[];
  readonly entryBlockId: string | undefined;
  readonly isNavigatingBackRef: MutableRef<boolean>;
  readonly responseData: TResponseData;
  readonly responseProvenance: ReturnType<typeof useResponseProvenance>;
  readonly ttc: TResponseTtc;
  readonly setTtc: Dispatch<StateUpdater<TResponseTtc>>;
  readonly isOnline: boolean;
  readonly cardArrangement: "casual" | "straight" | "simple" | "cardless";
  readonly isCardless: boolean;
  readonly linkSurveyCardMaxWidth: string | undefined;
  readonly contentRef: MutableRef<HTMLDivElement | null>;
  readonly showProgressBar: boolean;
  readonly getShowSurveyCloseButton: (offset: number) => boolean;
  readonly getShowLanguageSwitch: (offset: number) => boolean | null;
  readonly onFileUpload: (file: TJsFileUploadParams["file"], params?: TUploadFileConfig) => Promise<string>;
  readonly onChange: ReturnType<typeof useSurveyResponseActions>["onChange"];
  readonly reservedValues: ReturnType<typeof useSurveyRecallValues>["reservedValues"];
  readonly recallValues: ReturnType<typeof useSurveyRecallValues>["recallValues"];
  readonly onSubmit: ReturnType<typeof createSurveyNavigationActions>["onSubmit"];
  readonly onBack: ReturnType<typeof createSurveyNavigationActions>["onBack"];
  readonly retryResponse: ReturnType<typeof createSurveyNavigationActions>["retryResponse"];
}>;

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
    continuedResponse,
    isSpamProtectionEnabled,
    dir,
    setDir,
    placement,
    showCardlessPreviewLogoSlot,
    cardLogo,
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
    onSubmit,
    onBack,
    retryResponse,
  } = inputs;
  // The close button row an error card shows outside link surveys.
  const renderErrorCloseRow = (): JSX.Element | null =>
    localSurvey.type !== "link" ? (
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
            />
          </>
        );
      case TResponseErrorCodesEnum.RecaptchaError:
      case TResponseErrorCodesEnum.InvalidDeviceError:
      case TResponseErrorCodesEnum.ResponseAlreadyCompleted:
      case TResponseErrorCodesEnum.ResponseSendingErrorPermanent:
        return (
          <>
            {renderErrorCloseRow()}
            <ErrorComponent errorType={errorType} />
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
          onSubmit={(data, ttc) => onSubmit("start", data, ttc)}
          survey={localSurvey}
          languageCode={selectedLanguage}
          responseCount={responseCount}
          autoFocusEnabled={autoFocusEnabled || hasUserNavigatedRef.current}
          isCurrent={offset === 0}
          responseData={recallValues}
          variablesData={currentVariables}
          isPreviewMode={isPreviewMode}
          fullSizeCards={fullSizeCards}
          isCardless={isCardless}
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
            responseData={recallValues}
            variablesData={currentVariables}
            onOpenExternalURL={onOpenExternalURL}
            isPreviewMode={isPreviewMode}
            fullSizeCards={fullSizeCards}
            isCardless={isCardless}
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
            choiceIds={responseProvenance.forAnswers(responseData)}
            onChange={onChange}
            onSubmit={(data, ttc) => onSubmit(block.id, data, ttc)}
            onBack={() => onBack(block.id)}
            ttc={ttc}
            setTtc={setTtc}
            onFileUpload={onFileUpload}
            isFirstBlock={
              block.id === localSurvey.blocks[0]?.id || (history.length === 0 && block.id === entryBlockId)
            }
            visibleElementIds={visibleElementIds}
            // A continued response ignores the link's prefill: the replay decides (ADR 0090).
            skipPrefilled={skipPrefilled && !isNavigatingBackRef.current && !continuedResponse}
            prefilledResponseData={offset === 0 && !continuedResponse ? prefillResponseData : undefined}
            isLastBlock={block.id === localSurvey.blocks[localSurvey.blocks.length - 1].id}
            languageCode={selectedLanguage}
            autoFocusEnabled={autoFocusEnabled}
            shouldFocusOnMount={offset === 0 && (autoFocusEnabled || hasUserNavigatedRef.current)}
            isBackButtonHidden={localSurvey.isBackButtonHidden}
            isAutoProgressingEnabled={localSurvey.isAutoProgressingEnabled}
            onOpenExternalURL={onOpenExternalURL}
            dir={dir}
            fullSizeCards={fullSizeCards}
            isCardless={isCardless}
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
        onClose={onClose}
        questionIdx={blockIdx} // Now tracks block index, not question index
        hasInteracted={hasInteracted}
        setHasInteracted={setHasInteracted}>
        <div
          // No background of its own: the card wrapper around it (the `card` styling hook) already
          // paints bg-survey-bg, and a second fill here would cover a background set on that hook.
          className={cn(
            "no-scrollbar flex w-full flex-col justify-between transition-opacity duration-1000 ease-in-out",
            isCardless ? "" : "h-full overflow-hidden",
            offset === 0 || cardArrangement === "simple" || isCardless ? "opacity-100" : "opacity-0"
          )}>
          <div className={cn("relative")}>
            {renderCardTopBar(isLanguageSwitchVisible, isCloseButtonVisible, isCloseButtonBesideContent)}
            {offset === 0 && !isCardless && cardLogo?.url ? <CardLogo logo={cardLogo} /> : null}
            <div
              ref={contentRef}
              className={cn(
                loadingElement ? "animate-pulse opacity-60" : "",
                fullSizeCards ? "" : "my-auto",
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_HEADLINE_CLEARANCE_CLASS_NAME,
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_SCROLL_FADE_CLASS_NAME
              )}>
              {renderCardBody(blockIdx, offset)}
            </div>

            <div
              className={cn(
                "flex flex-col justify-center gap-2",
                isCloseButtonVisible || isLanguageSwitchVisible ? "p-2" : "p-3"
              )}>
              {isBrandingEnabled ? <FormbricksBranding /> : null}
              {isSpamProtectionEnabled ? <RecaptchaBranding /> : null}
            </div>
          </div>
        </div>
      </AutoCloseWrapper>
    );
  };

  // Survey instructions, available on every page. They live on the welcome card, which the
  // respondent leaves after one click and can never get back to — so the text that explains what the
  // survey is for was gone for the rest of it (the second half of the 2.4.2 VPAT finding).
  //
  // Rendered once here rather than inside getCardContent, which runs per card and would emit a
  // duplicate id for every peeking card in the stacked layout. Visually hidden: the card designs
  // have no room for a persistent block, and a sighted respondent has already read it on the
  // welcome card. SurveyContainer points the form's aria-describedby at this id, so a screen reader
  // announces it on entry to each page.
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
