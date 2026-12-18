import { useEffect, useRef } from "preact/hooks";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData } from "@formbricks/types/responses";
import { getSurveyPagePosition } from "@/lib/survey-page";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";

type TUseSurveyHostCallbacksInputs = Readonly<{
  readonly languageCode: SurveyContainerProps["languageCode"];
  readonly getSetIsError: SurveyContainerProps["getSetIsError"];
  readonly getSetIsResponseSendingFinished: SurveyContainerProps["getSetIsResponseSendingFinished"];
  readonly getSetBlockId: SurveyContainerProps["getSetBlockId"];
  readonly getSetResponseData: SurveyContainerProps["getSetResponseData"];
  readonly onLanguageChange: SurveyContainerProps["onLanguageChange"];
  readonly onPageChange: SurveyContainerProps["onPageChange"];
  readonly t: ReturnType<typeof useTranslation>["t"];
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly blockId: ReturnType<typeof useSurveyDisplaySession>["blockId"];
  readonly setBlockId: ReturnType<typeof useSurveyDisplaySession>["setBlockId"];
  readonly setShowError: ReturnType<typeof useSurveyInteractionState>["setShowError"];
  readonly setIsResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["setIsResponseSendingFinished"];
  readonly selectedLanguage: ReturnType<typeof useSurveyInteractionState>["selectedLanguage"];
  readonly setSelectedLanguage: ReturnType<typeof useSurveyInteractionState>["setSelectedLanguage"];
  readonly setResponseData: Dispatch<StateUpdater<TResponseData>>;
}>;

export function useSurveyHostCallbacks(inputs: TUseSurveyHostCallbacksInputs) {
  const {
    languageCode,
    getSetIsError,
    getSetIsResponseSendingFinished,
    getSetBlockId,
    getSetResponseData,
    onLanguageChange,
    onPageChange,
    t,
    localSurvey,
    blockId,
    setBlockId,
    setShowError,
    setIsResponseSendingFinished,
    selectedLanguage,
    setSelectedLanguage,
    setResponseData,
  } = inputs;
  useEffect(() => {
    if (getSetIsError) {
      getSetIsError((value: boolean) => {
        setShowError(value);
      });
    }
  }, [getSetIsError, setShowError]);

  useEffect(() => {
    if (getSetBlockId) {
      getSetBlockId((value: string) => {
        setBlockId(value);
      });
    }
  }, [getSetBlockId, setBlockId]);

  useEffect(() => {
    if (getSetResponseData) {
      getSetResponseData((value: TResponseData) => {
        setResponseData(value);
      });
    }
  }, [getSetResponseData, setResponseData]);

  useEffect(() => {
    if (getSetIsResponseSendingFinished) {
      getSetIsResponseSendingFinished((value: boolean) => {
        setIsResponseSendingFinished(value);
      });
    }
  }, [getSetIsResponseSendingFinished, setIsResponseSendingFinished]);

  // Follows a changed `languageCode` (the editor's preview). Not on mount: a continued response opens in
  // the language it was started in, not the one the page names (ADR 0090).
  const followedLanguageCodeRef = useRef(languageCode);

  useEffect(() => {
    if (followedLanguageCodeRef.current === languageCode) return;
    followedLanguageCodeRef.current = languageCode;
    setSelectedLanguage(languageCode);
  }, [languageCode, setSelectedLanguage]);

  // Report the active language (initial value + every switch) so a link-survey
  // host can keep the page lang/dir in sync (WCAG 3.1.1). Embedded widgets pass
  // no callback, so the host page is never touched.
  useEffect(() => {
    onLanguageChange?.(selectedLanguage);
  }, [selectedLanguage, onLanguageChange]);

  // Report the respondent's position (initial card + every navigation) so a link-survey host can
  // title the document per step (WCAG 2.4.2). The label is localized HERE rather than by the host:
  // the survey knows its own active language, while the host's i18n is in the viewer's UI locale,
  // so a title assembled there would mix the two. Embedded widgets pass no callback.
  useEffect(() => {
    if (!onPageChange) return;
    const { index, total } = getSurveyPagePosition(localSurvey, blockId);
    onPageChange({
      index,
      total,
      label: t("common.page_x_of_y", { current: index, total }),
    });
  }, [blockId, localSurvey, onPageChange, t]);
}
