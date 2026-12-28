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
 * Acknowledged only when the response queue reports that the server accepted a write finishing this
 * response (`onFinishedResponseAcknowledged`): the finishing update, a create carrying `finished`, or
 * that write replayed by a reconnect sync. A finished response cannot be written again, so its ID can
 * no longer be used to overwrite the answers. Never by an earlier page's create, by a restored
 * snapshot, or by a sync that only sent another display's response.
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
