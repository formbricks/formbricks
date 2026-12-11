import { useEffect, useRef, useState } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { applySurveyLanguageToLabels } from "@/lib/i18n-utils";
import { clearSignatureDrafts } from "@/lib/signature-answer";
import type { CardVisit } from "@/lib/survey-submission";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyStartState } from "./survey-start-state";

type TUseSurveyInteractionStateInputs = Readonly<{
  readonly languageCode: SurveyContainerProps["languageCode"];
  readonly getSetIsResponseSendingFinished: SurveyContainerProps["getSetIsResponseSendingFinished"];
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly startLanguage: ReturnType<typeof useSurveyStartState>["startLanguage"];
  readonly signatureDraftsRef: ReturnType<typeof useSurveyDisplaySession>["signatureDraftsRef"];
  readonly cardVisit: ReturnType<typeof useSurveyDisplaySession>["cardVisit"];
}>;

export function useSurveyInteractionState(inputs: TUseSurveyInteractionStateInputs) {
  const {
    languageCode,
    getSetIsResponseSendingFinished,
    localSurvey,
    startLanguage,
    signatureDraftsRef,
    cardVisit,
  } = inputs;
  const [errorType, setErrorType] = useState<TResponseErrorCodesEnum | undefined>(undefined);

  const [showError, setShowError] = useState(false);

  const [isRetrying, setIsRetrying] = useState(false);

  const [isResponseSendingFinished, setIsResponseSendingFinished] = useState(
    !getSetIsResponseSendingFinished
  );

  const [isSurveyFinished, setIsSurveyFinished] = useState(false);

  useEffect(() => {
    if (isSurveyFinished) clearSignatureDrafts(signatureDraftsRef.current);
  }, [isSurveyFinished, signatureDraftsRef]);

  const [selectedLanguage, setSelectedLanguage] = useState(startLanguage);

  // A continued response opens in the language it was started in (ADR 0090), which can differ from the
  // one the page passed, for instance a link with another `lang`. The labels follow it too, once, as if
  // the respondent had picked it in the language switch, which owns the labels from then on.
  const continuedLanguageAppliedRef = useRef(false);

  useEffect(() => {
    if (continuedLanguageAppliedRef.current || startLanguage === languageCode) return;
    continuedLanguageAppliedRef.current = true;
    void applySurveyLanguageToLabels(startLanguage, localSurvey.languages);
  }, [startLanguage, languageCode, localSurvey.languages]);

  const [loadingCardVisit, setLoadingCardVisit] = useState<CardVisit | null>(null);

  const loadingElement = loadingCardVisit === cardVisit;
  return {
    errorType,
    setErrorType,
    showError,
    setShowError,
    isRetrying,
    setIsRetrying,
    isResponseSendingFinished,
    setIsResponseSendingFinished,
    isSurveyFinished,
    setIsSurveyFinished,
    selectedLanguage,
    setSelectedLanguage,
    setLoadingCardVisit,
    loadingElement,
  };
}
