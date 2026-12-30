import { useCallback } from "preact/hooks";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type {
  TResponseChoiceIds,
  TResponseData,
  TResponseUpdate,
  TResponseVariables,
} from "@formbricks/types/responses";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { type TWebSurveyMeta } from "@/lib/browser-context";
import { takeLowQualityFlag } from "@/lib/low-quality-flag";
import { useResponseProvenance } from "@/lib/response-provenance";
import { ResponseQueue } from "@/lib/response-queue";
import { SurveyState } from "@/lib/survey-state";
import { getDefaultLanguageCode } from "@/lib/utils";
import type { useSurveyDisplayLifecycle } from "./survey-display-lifecycle";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import type { useSurveyStartState } from "./survey-start-state";
import { type VariableStackEntry } from "./survey-state-helpers";

/**
 * Named only by a save that stores one of the link's answers, so a click counts as applied once its answer is
 * stored. After a Restart none is applied, and the save that creates the new response names them: a reload of the
 * link would otherwise count as a new click and replace what the respondent answered since.
 */
const namesLinkAnswers = (
  prefillResponseData: SurveyContainerProps["prefillResponseData"],
  { data }: TResponseUpdate,
  { responseId }: SurveyState
): boolean =>
  prefillResponseData
    ? Object.keys(prefillResponseData).some((id) => Object.hasOwn(data, id))
    : responseId === null;

type TUseSurveyResponseActionsInputs = Readonly<{
  readonly appUrl: SurveyContainerProps["appUrl"];
  readonly isPreviewMode: Exclude<SurveyContainerProps["isPreviewMode"], undefined>;
  readonly userId: SurveyContainerProps["userId"];
  readonly contactId: SurveyContainerProps["contactId"];
  readonly survey: SurveyContainerProps["survey"];
  readonly onResponse: SurveyContainerProps["onResponse"];
  readonly prefillResponseData: SurveyContainerProps["prefillResponseData"];
  readonly linkAnswers: SurveyContainerProps["linkAnswers"];
  readonly action: SurveyContainerProps["action"];
  readonly creativeId: SurveyContainerProps["creativeId"];
  readonly workspaceId: string | undefined;
  readonly surveyState: SurveyState | null;
  readonly setlocalSurvey: Dispatch<StateUpdater<TJsWorkspaceStateSurvey>>;
  readonly webSurveyMetaRef: ReturnType<typeof useSurveyStartState>["webSurveyMetaRef"];
  readonly ingestedFieldsRecord: ReturnType<typeof useSurveyStartState>["ingestedFieldsRecord"];
  readonly currentVariables: ReturnType<typeof useSurveyStartState>["currentVariables"];
  readonly setCurrentVariables: ReturnType<typeof useSurveyStartState>["setCurrentVariables"];
  readonly triggerResponseCreatedOnce: ReturnType<
    typeof useSurveyDisplaySession
  >["triggerResponseCreatedOnce"];
  readonly responseQueue: ResponseQueue | null;
  readonly originalQuestionRequiredStates: ReturnType<
    typeof useSurveyQuestionConfiguration
  >["originalQuestionRequiredStates"];
  readonly questionRequiredByMap: ReturnType<typeof useSurveyQuestionConfiguration>["questionRequiredByMap"];
  readonly clearRequiredChangesForQuestion: ReturnType<
    typeof useSurveyQuestionConfiguration
  >["clearRequiredChangesForQuestion"];
  readonly setIsResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["setIsResponseSendingFinished"];
  readonly setResponseData: Dispatch<StateUpdater<TResponseData>>;
  readonly responseProvenance: ReturnType<typeof useResponseProvenance>;
  readonly setVariableStack: Dispatch<StateUpdater<VariableStackEntry[]>>;
  readonly lowQualityFlagRef: ReturnType<typeof useSurveyDisplayLifecycle>["lowQualityFlagRef"];
}>;

export function useSurveyResponseActions(inputs: TUseSurveyResponseActionsInputs) {
  const {
    appUrl,
    isPreviewMode,
    userId,
    contactId,
    survey,
    onResponse,
    prefillResponseData,
    linkAnswers,
    action,
    creativeId,
    workspaceId,
    surveyState,
    setlocalSurvey,
    webSurveyMetaRef,
    ingestedFieldsRecord,
    currentVariables,
    setCurrentVariables,
    triggerResponseCreatedOnce,
    responseQueue,
    originalQuestionRequiredStates,
    questionRequiredByMap,
    clearRequiredChangesForQuestion,
    setIsResponseSendingFinished,
    setResponseData,
    responseProvenance,
    setVariableStack,
    lowQualityFlagRef,
  } = inputs;
  // Merges into the latest answers, not this render's copy: a file upload calls this when it
  // finishes, seconds after the render it started in, and other answers may have changed since.
  const onChange = (responseDataUpdate: TResponseData, choiceIds?: TResponseChoiceIds) => {
    responseProvenance.capture(responseDataUpdate, choiceIds);
    setResponseData((prev) => ({ ...prev, ...responseDataUpdate }));
  };

  const onChangeVariables = (variables: TResponseVariables) => {
    const updatedVariables = { ...currentVariables, ...variables };
    setCurrentVariables(updatedVariables);
  };

  const makeQuestionsRequired = (requiredQuestionIds: string[]): void => {
    const updateElementIfRequired = (element: TSurveyElement) => {
      if (requiredQuestionIds.includes(element.id)) {
        return { ...element, required: true };
      }
      return element;
    };

    const updateBlockElements = (block: TSurveyBlock) => ({
      ...block,
      elements: block.elements.map(updateElementIfRequired),
    });

    setlocalSurvey((prevSurvey) => ({
      ...prevSurvey,
      blocks: prevSurvey.blocks.map(updateBlockElements),
    }));
  };

  const revertRequiredChangesByQuestion = (questionId: string): void => {
    const questionsToRevert = questionRequiredByMap.current[questionId] || [];

    if (questionsToRevert.length > 0) {
      const revertElementIfNeeded = (element: TSurveyElement) => {
        if (questionsToRevert.includes(element.id)) {
          return {
            ...element,
            required: originalQuestionRequiredStates[element.id] ?? element.required,
          };
        }
        return element;
      };

      const updateBlockElements = (block: TSurveyBlock) => ({
        ...block,
        elements: block.elements.map(revertElementIfNeeded),
      });

      setlocalSurvey((prevSurvey) => ({
        ...prevSurvey,
        blocks: prevSurvey.blocks.map(updateBlockElements),
      }));

      // remove the question from the map
      clearRequiredChangesForQuestion(questionId);
    }
  };

  const pushVariableState = (currentQuestionId: string) => {
    setVariableStack((prevStack) => [
      ...prevStack,
      { questionId: currentQuestionId, variables: { ...currentVariables } },
    ]);
  };

  const popVariableState = () => {
    setVariableStack((prevStack) => {
      const newStack = [...prevStack];
      const poppedState = newStack.pop();
      if (poppedState) {
        setCurrentVariables(poppedState.variables);
      }
      return newStack;
    });
  };

  const getWebSurveyMeta = useCallback(
    (): TWebSurveyMeta => webSurveyMetaRef.current?.() ?? {},
    [webSurveyMetaRef]
  );

  const onResponseCreateOrUpdate = useCallback(
    async (responseUpdate: TResponseUpdate) => {
      // Always trigger the onResponse callback even in preview mode
      if (!appUrl || !workspaceId) {
        onResponse?.({
          data: responseUpdate.data,
          ttc: responseUpdate.ttc,
          finished: responseUpdate.finished,
          variables: responseUpdate.variables,
          language: responseUpdate.language,
          endingId: responseUpdate.endingId,
        });
        return;
      }

      // Skip response creation in preview mode but still trigger the onResponseCreated callback (once)
      if (isPreviewMode) {
        triggerResponseCreatedOnce();

        // When in preview mode, set isResponseSendingFinished to true if the response is finished
        if (responseUpdate.finished) {
          setIsResponseSendingFinished(true);
        }
        return;
      }

      if (surveyState && responseQueue) {
        if (contactId) {
          surveyState.updateContactId(contactId);
        }

        if (userId) {
          surveyState.updateUserId(userId);
        }

        responseQueue.updateSurveyState(surveyState);
        const { send: markLowQuality, next: lowQualityFlag } = takeLowQualityFlag(lowQualityFlagRef.current);
        lowQualityFlagRef.current = lowQualityFlag;
        responseQueue.add({
          ...(markLowQuality && { markLowQuality: true }),
          data: responseUpdate.data,
          ttc: responseUpdate.ttc,
          finished: responseUpdate.finished,
          language:
            responseUpdate.language === "default" ? getDefaultLanguageCode(survey) : responseUpdate.language,
          meta: {
            ...getWebSurveyMeta(),
            action,
            // Meta is written on create only, so the id rides on every write to be on the first.
            ...(creativeId && { openedByCreativeId: creativeId }),
          },
          variables: responseUpdate.variables,
          displayId: surveyState.displayId,
          endingId: responseUpdate.endingId,
          notShown: responseUpdate.notShown,
          choiceIds: responseUpdate.choiceIds,
          ...(namesLinkAnswers(prefillResponseData, responseUpdate, surveyState) && { linkAnswers }),
          // The filtered record, not the raw prop: `ResponseQueue` merges `hiddenFields` over `data`
          // on every submit, so sending the raw bag here would put the dropped and uncoerced values
          // straight back.
          hiddenFields: ingestedFieldsRecord,
        });
        // No trigger here: the queue's onResponseCreated ack fires it with the persisted responseId.
      }
    },
    [
      appUrl,
      workspaceId,
      isPreviewMode,
      surveyState,
      responseQueue,
      onResponse,
      prefillResponseData,
      linkAnswers,
      triggerResponseCreatedOnce,
      contactId,
      userId,
      survey,
      action,
      creativeId,
      ingestedFieldsRecord,
      getWebSurveyMeta,
      setIsResponseSendingFinished,
      lowQualityFlagRef,
    ]
  );
  return {
    onChange,
    onChangeVariables,
    makeQuestionsRequired,
    revertRequiredChangesByQuestion,
    pushVariableState,
    popVariableState,
    getWebSurveyMeta,
    onResponseCreateOrUpdate,
  };
}
