import { useCallback, useRef, useState } from "react";
import type { SurveyContainerProps, TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseHiddenFieldValue } from "@formbricks/types/responses";
import {
  checkLinkSurveyContinuation,
  restartLinkSurvey,
  restartSurveyInvite,
} from "@/modules/survey/link/lib/api-client";
import { openWithRetry } from "@/modules/survey/link/lib/open-with-retry";

type TUseFinishLaterInput = Readonly<{
  distributionId?: string;
  inviteToken?: string;
  /** The page can keep a key for this link; see `SurveyContainerProps`. Never true on an invite. */
  requestContinueKey: boolean;
  continuedResponse?: TSurveyContinuedResponse;
  /** The hidden fields a link starts with without earlier answers. */
  hiddenFieldsRecord: TResponseHiddenFieldValue;
  /** After a Restart, so a reload doesn't fill in the link's answers again. */
  onRestarted: () => void;
}>;

/** Repeated once when it fails on the way: a restart the server made but the page missed would mix answers. */
const restartOrThrow = async <T>(restart: () => Promise<T>): Promise<T> => {
  const outcome = await openWithRetry(restart);
  if (outcome.kind === "opened") return outcome.value;
  throw outcome.kind === "failed" ? outcome.error : new Error("The survey can't be answered anymore");
};

/**
 * When the survey may say "Progress saved", and what Restart does (ADR 0122, 0124). An invite's link always
 * gets back to its response. A survey link does only when the browser kept the key, which the server is
 * asked after the first save, since scripts can't read the cookie; a browser that blocks it never sees the line.
 */
export const useFinishLater = ({
  distributionId,
  inviteToken,
  requestContinueKey,
  continuedResponse,
  hiddenFieldsRecord,
  onRestarted,
}: TUseFinishLaterInput): Pick<
  SurveyContainerProps,
  "isProgressSaved" | "onResponseCreated" | "onRestart"
> => {
  const [isProgressSaved, setIsProgressSaved] = useState(Boolean(continuedResponse));
  const responseIdRef = useRef(continuedResponse?.id);

  // Stable, because the survey rebuilds its queue when this callback changes.
  const onResponseCreated = useCallback(
    async (responseId?: string) => {
      responseIdRef.current = responseId;
      if (inviteToken) {
        setIsProgressSaved(true);
      } else if (requestContinueKey && distributionId && responseId) {
        const check = await openWithRetry(() => checkLinkSurveyContinuation({ distributionId, responseId }));
        setIsProgressSaved(check.kind === "opened" && check.value.canContinue);
      }
    },
    [inviteToken, requestContinueKey, distributionId]
  );

  if (inviteToken) {
    const onRestart = async () => {
      const { continuedResponse: emptied } = await restartOrThrow(() =>
        restartSurveyInvite({ token: inviteToken })
      );
      onRestarted();
      return { continuedResponse: emptied ?? undefined };
    };
    return { isProgressSaved, onResponseCreated, onRestart };
  }
  if (requestContinueKey && distributionId) {
    const onRestart = async () => {
      const responseId = responseIdRef.current;
      if (responseId) await restartOrThrow(() => restartLinkSurvey({ distributionId, responseId }));
      setIsProgressSaved(false);
      onRestarted();
      return { hiddenFieldsRecord };
    };
    return { isProgressSaved, onResponseCreated, onRestart };
  }
  return {};
};
