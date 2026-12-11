import { useCallback, useEffect, useMemo, useRef } from "preact/hooks";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { getElementsFromSurveyBlocks } from "@/lib/utils";
import type { useSurveyStartState } from "./survey-start-state";
import { seedComputedVariables } from "./survey-state-helpers";

type TUseSurveyQuestionConfigurationInputs = Readonly<{
  readonly survey: SurveyContainerProps["survey"];
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly setlocalSurvey: Dispatch<StateUpdater<TJsWorkspaceStateSurvey>>;
  readonly continued: ReturnType<typeof useSurveyStartState>["continued"];
  readonly setCurrentVariables: ReturnType<typeof useSurveyStartState>["setCurrentVariables"];
}>;

export function useSurveyQuestionConfiguration(inputs: TUseSurveyQuestionConfigurationInputs) {
  const { survey, localSurvey, setlocalSurvey, continued, setCurrentVariables } = inputs;
  const questions = useMemo(() => getElementsFromSurveyBlocks(localSurvey.blocks), [localSurvey.blocks]);

  const originalQuestionRequiredStates = useMemo(() => {
    return questions.reduce<Record<string, boolean>>((acc, question) => {
      acc[question.id] = question.required;
      return acc;
    }, {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only recompute when blocks structure changes
  }, [survey.blocks]);

  // state to keep track of the questions that were made required by each specific question's logic
  const questionRequiredByMap = useRef<Record<string, string[]>>(continued?.requiredQuestionIdsBy ?? {});
  const recordRequiredChanges = useCallback((questionId: string, requiredQuestionIds: string[]) => {
    questionRequiredByMap.current[questionId] = requiredQuestionIds;
  }, []);
  const clearRequiredChangesForQuestion = useCallback((questionId: string) => {
    delete questionRequiredByMap.current[questionId];
  }, []);

  // Update localSurvey when the survey prop changes (it changes in case of survey editor)
  useEffect(() => {
    setlocalSurvey(survey);
  }, [survey, setlocalSurvey]);

  // ENG-1837: computed fields are seeded from their definitions in the EmbeddedData tables. The
  // first seed is `startOutcome`'s, with what the rules before the first question set on top
  // (ENG-6932); this re-seeds only when the definitions change afterwards (the editor's preview).
  const seededEmbeddedFieldsRef = useRef(survey.embeddedFields);

  useEffect(() => {
    if (survey.embeddedFields === seededEmbeddedFieldsRef.current) return;
    seededEmbeddedFieldsRef.current = survey.embeddedFields;
    setCurrentVariables(seedComputedVariables(survey.embeddedFields));
  }, [survey.embeddedFields, setCurrentVariables]);
  return {
    questions,
    originalQuestionRequiredStates,
    questionRequiredByMap,
    recordRequiredChanges,
    clearRequiredChangesForQuestion,
  };
}
