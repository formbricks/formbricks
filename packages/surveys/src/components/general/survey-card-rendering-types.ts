import type { Dispatch, StateUpdater } from "preact/hooks";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import type { TJsFileUploadParams, TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import type { TUploadFileConfig } from "@formbricks/types/storage";
import type { useResponseProvenance } from "@/lib/response-provenance";
import type { ResponseQueue } from "@/lib/response-queue";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { createSurveyNavigationActions } from "./survey-navigation-actions";
import type { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import type { useSurveyRecallValues } from "./survey-recall-values";
import type { useSurveyResponseActions } from "./survey-response-actions";
import type { MutableRef } from "./survey-runtime-types";
import type { useSurveyStartState } from "./survey-start-state";

export type TRenderSurveyCardsInputs = Readonly<{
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
  /** Restarts the survey; only set when the survey may say that the progress is saved. */
  readonly restart: (() => Promise<void>) | undefined;
  readonly restartDeletesAnswers: boolean;
  readonly hasUnsentAnswers: boolean;
  readonly isRestarting: boolean;
  readonly isSpamProtectionEnabled: SurveyContainerProps["isSpamProtectionEnabled"];
  readonly dir: Exclude<SurveyContainerProps["dir"], undefined>;
  readonly setDir: SurveyContainerProps["setDir"];
  readonly placement: SurveyContainerProps["placement"];
  readonly showCardlessPreviewLogoSlot: Exclude<
    SurveyContainerProps["showCardlessPreviewLogoSlot"],
    undefined
  >;
  readonly cardLogo: SurveyContainerProps["cardLogo"];
  readonly embedded: boolean;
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
  /** Endings only: `recallValues` plus the acknowledged response ID (ENG-6864). */
  readonly endingRecallValues: ReturnType<typeof useSurveyRecallValues>["endingRecallValues"];
  readonly onSubmit: ReturnType<typeof createSurveyNavigationActions>["onSubmit"];
  readonly onBack: ReturnType<typeof createSurveyNavigationActions>["onBack"];
  readonly retryResponse: ReturnType<typeof createSurveyNavigationActions>["retryResponse"];
}>;
