import { useCallback, useRef } from "preact/hooks";
import type { SurveyContainerProps, TSurveyResponseSave } from "@formbricks/types/formbricks-surveys";
import { ApiClient } from "@/lib/api-client";

type TContinueSecretProps = Pick<
  SurveyContainerProps,
  | "appUrl"
  | "workspaceId"
  | "survey"
  | "continueSecret"
  | "continuedResponse"
  | "restartHiddenFieldsRecord"
  | "isProgressSaved"
  | "onResponseSaved"
  | "onRestart"
>;

/**
 * Finish later in a mobile app (ADR 0123). The released SDKs report only that a response was created, so the
 * survey does the rest of the host's part itself: it knows from the create's answer whether the response can be
 * continued, and it ends the key on Restart. SDK Core keeps the key. Without a secret, the host's own props count.
 */
export const useContinueSecret = ({
  appUrl,
  workspaceId,
  survey: { id: surveyId },
  continueSecret,
  continuedResponse,
  restartHiddenFieldsRecord,
  isProgressSaved,
  onResponseSaved,
  onRestart,
}: TContinueSecretProps): Pick<TContinueSecretProps, "isProgressSaved" | "onResponseSaved" | "onRestart"> => {
  const keyRef = useRef(continuedResponse && continueSecret && `${continuedResponse.id}.${continueSecret}`);

  // Stable, since the survey's response queue is keyed on it.
  const recordSave = useCallback(({ continueKey, finished }: TSurveyResponseSave): Promise<boolean> => {
    keyRef.current = finished ? undefined : (continueKey ?? keyRef.current);
    return Promise.resolve(keyRef.current !== undefined);
  }, []);

  if (!continueSecret || !appUrl || !workspaceId) return { isProgressSaved, onResponseSaved, onRestart };

  return {
    isProgressSaved: continuedResponse !== undefined,
    onResponseSaved: recordSave,
    onRestart: async () => {
      const key = keyRef.current;
      if (key) {
        const ended = await new ApiClient({ appUrl, workspaceId }).endContinueKey({ surveyId, key });
        if (!ended.ok) throw new Error("the response could not be ended");
        keyRef.current = undefined;
      }
      return { hiddenFieldsRecord: restartHiddenFieldsRecord };
    },
  };
};
