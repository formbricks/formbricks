import {
  type TOutboundSurvey,
  isRestrictedSurveyPick,
  isSkippedByAllSurveysConnection,
} from "@/modules/survey/visibility/lib/outbound";

type TWebhookPickerSurvey = TOutboundSurvey & Readonly<{ name: string }>;

export interface TWebhookSurveyOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

/**
 * The webhook survey picker's options. With the visibility gate on, a restricted survey cannot be
 * newly picked: it is listed disabled and marked with `restrictedLabel`. One the webhook already uses
 * (`attachedSurveyIds`) stays a normal option so it can be removed.
 */
export const getWebhookSurveyOptions = (
  surveys: ReadonlyArray<TWebhookPickerSurvey>,
  surveyVisibilityEnabled: boolean,
  restrictedLabel: string,
  attachedSurveyIds?: ReadonlyArray<string>
): TWebhookSurveyOption[] =>
  surveys.map((survey) => {
    const isRestrictedPick = isRestrictedSurveyPick(surveyVisibilityEnabled, survey, attachedSurveyIds);
    return {
      value: survey.id,
      label: survey.name,
      ...(isRestrictedPick && { description: restrictedLabel, disabled: true }),
    };
  });

/**
 * Applies the picker's new selection to the stored survey ids. The picker only knows the surveys it
 * lists (the user's visible ones, capped), so an attached id it does not list is kept rather than
 * silently dropped on save.
 */
export const mergePickedSurveyIds = (
  previousSurveyIds: ReadonlyArray<string>,
  pickedSurveyIds: ReadonlyArray<string>,
  listedSurveyIds: ReadonlyArray<string>
): string[] => {
  const listed = new Set(listedSurveyIds);
  return [...previousSurveyIds.filter((id) => !listed.has(id)), ...pickedSurveyIds];
};

/**
 * The names a webhook's list row and Overview show for the surveys it serves. An all-surveys webhook
 * (`surveyIds` empty) lists only the surveys dispatch delivers for: with the visibility gate on, a
 * restricted survey is skipped (ENG-3942). A webhook's chosen surveys are listed as chosen, restricted
 * ones included, since the row marks those as paused; one the viewer can't see is left out.
 */
export const getWebhookSurveyNames = (
  surveyIds: ReadonlyArray<string>,
  surveys: ReadonlyArray<TWebhookPickerSurvey>,
  surveyVisibilityEnabled: boolean
): string[] => {
  if (surveyIds.length === 0) {
    return surveys
      .filter((survey) => !isSkippedByAllSurveysConnection(surveyVisibilityEnabled, survey))
      .map((survey) => survey.name);
  }
  const namesById = new Map(surveys.map((survey) => [survey.id, survey.name]));
  return surveyIds.flatMap((surveyId) => {
    const name = namesById.get(surveyId);
    return name === undefined ? [] : [name];
  });
};
