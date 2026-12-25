import { useEffect } from "preact/hooks";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import type { TResponseChoiceIds } from "@formbricks/types/responses";
import type { TContinueResponseResult } from "@/lib/continue-response";
import { buildNotShownRecord } from "@/lib/not-shown-record";
import type { useResponseProvenance } from "@/lib/response-provenance";
import type { useSurveyResponseActions } from "./survey-response-actions";

/** The earlier answers' choice IDs, without those of an answer the link replaced. */
export const getKeptChoiceIds = (
  { submittedLinkAnswers, openLinkAnswers }: TContinueResponseResult,
  choiceIds: TResponseChoiceIds | undefined
): TResponseChoiceIds =>
  Object.fromEntries(
    Object.entries(choiceIds ?? {}).filter(
      ([id]) => !Object.hasOwn(submittedLinkAnswers, id) && !Object.hasOwn(openLinkAnswers, id)
    )
  );

type TUseSurveyLinkAnswersInputs = Readonly<{
  readonly survey: SurveyContainerProps["survey"];
  readonly continued: TContinueResponseResult | null;
  readonly startLanguage: string;
  readonly responseProvenance: ReturnType<typeof useResponseProvenance>;
  readonly onResponseCreateOrUpdate: ReturnType<typeof useSurveyResponseActions>["onResponseCreateOrUpdate"];
}>;

/**
 * Saves the answers of a new click in an email embed as the survey opens (ADR 0119): the replay passed their
 * pages, so no page submits them, and the respondent may leave at once. A first click is saved then too.
 */
export const useSurveyLinkAnswers = ({
  survey,
  continued,
  startLanguage,
  responseProvenance,
  onResponseCreateOrUpdate,
}: TUseSurveyLinkAnswersInputs): void => {
  useEffect(() => {
    if (!continued || Object.keys(continued.submittedLinkAnswers).length === 0) return;
    const { submittedLinkAnswers: data, entryNotShownStep, notShownSteps, ttc, variables } = continued;
    void onResponseCreateOrUpdate({
      data,
      choiceIds: responseProvenance.forAnswers(data),
      ttc: Object.fromEntries(Object.keys(data).map((id) => [id, ttc[id]])),
      finished: false,
      variables,
      language: startLanguage,
      notShown: buildNotShownRecord(
        survey,
        entryNotShownStep ? [entryNotShownStep, ...notShownSteps] : notShownSteps
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the survey opens
  }, []);
};
