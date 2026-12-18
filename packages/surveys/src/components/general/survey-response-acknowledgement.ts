import { useCallback, useState } from "preact/hooks";
import { SurveyState } from "@/lib/survey-state";

type TUseSurveyResponseAcknowledgementInputs = Readonly<{
  readonly surveyState: SurveyState | null;
}>;

/**
 * The response ID the server acknowledged for this run, which endings may recall (ENG-6864).
 *
 * Kept with the `SurveyState` it was acknowledged for, so a state the memo rebuilds starts without
 * one, and per mount, so a restarted survey never shows the previous run's ID. Preview never reaches
 * the queue, so it never has one and endings show the fallback.
 *
 * Acknowledged by the response queue's create ack, by its sending-finished callback (an ID this mount
 * did not create: a continued or single-use response) and by a successful offline sync. Never by a
 * restored snapshot alone: the server has not taken that response yet.
 */
export function useSurveyResponseAcknowledgement(inputs: TUseSurveyResponseAcknowledgementInputs) {
  const { surveyState } = inputs;
  const [acknowledgedResponse, setAcknowledgedResponse] = useState<{
    surveyState: SurveyState;
    responseId: string;
  } | null>(null);

  const acknowledgeResponse = useCallback(
    (acknowledgedState: SurveyState, responseId: string | null | undefined) => {
      if (responseId) setAcknowledgedResponse({ surveyState: acknowledgedState, responseId });
    },
    []
  );

  const acknowledgedResponseId =
    surveyState && acknowledgedResponse?.surveyState === surveyState ? acknowledgedResponse.responseId : null;

  return { acknowledgedResponseId, acknowledgeResponse };
}
