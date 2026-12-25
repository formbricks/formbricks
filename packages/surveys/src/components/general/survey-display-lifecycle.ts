import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { ApiClient } from "@/lib/api-client";
import { readSourceParam } from "@/lib/browser-context";
import { type TFinishOnLoad } from "@/lib/finish-on-load";
import { type TLowQualityFlag, startLowQualityFlag } from "@/lib/low-quality-flag";
import { ResponseQueue } from "@/lib/response-queue";
import { SurveyState } from "@/lib/survey-state";
import type { useSurveyStartState } from "./survey-start-state";

type TUseSurveyDisplayLifecycleInputs = Readonly<{
  readonly appUrl: SurveyContainerProps["appUrl"];
  readonly isPreviewMode: Exclude<SurveyContainerProps["isPreviewMode"], undefined>;
  readonly userId: SurveyContainerProps["userId"];
  readonly contactId: SurveyContainerProps["contactId"];
  readonly survey: SurveyContainerProps["survey"];
  readonly onDisplay: SurveyContainerProps["onDisplay"];
  readonly onDisplayCreated: SurveyContainerProps["onDisplayCreated"];
  readonly creativeId: SurveyContainerProps["creativeId"];
  readonly workspaceId: string | undefined;
  readonly apiClient: ApiClient | null;
  readonly surveyState: SurveyState | null;
  readonly startOutcome: ReturnType<typeof useSurveyStartState>["startOutcome"];
  readonly continued: ReturnType<typeof useSurveyStartState>["continued"];
  readonly isContinuing: boolean;
  readonly offlinePersistEnabled: ReturnType<typeof useSurveyStartState>["offlinePersistEnabled"];
  readonly persistSurveyStateSnapshot: ReturnType<typeof useSurveyStartState>["persistSurveyStateSnapshot"];
  readonly responseQueue: ResponseQueue | null;
  readonly progressRestored: boolean;
}>;

export function useSurveyDisplayLifecycle(inputs: TUseSurveyDisplayLifecycleInputs) {
  const {
    appUrl,
    isPreviewMode,
    userId,
    contactId,
    survey,
    onDisplay,
    onDisplayCreated,
    creativeId,
    workspaceId,
    apiClient,
    surveyState,
    startOutcome,
    continued,
    isContinuing,
    offlinePersistEnabled,
    persistSurveyStateSnapshot,
    responseQueue,
    progressRestored,
  } = inputs;
  const createDisplay = useCallback(async () => {
    // Skip display creation in preview mode but still trigger the onDisplayCreated callback
    if (isPreviewMode) {
      // Fire and forget, as before: a preview has no display to wait for.
      void onDisplayCreated?.();
      void onDisplay?.();
      return;
    }

    if (apiClient && surveyState && responseQueue) {
      try {
        const display = await apiClient.createDisplay({
          surveyId: survey.id,
          ...(userId && { userId }),
          ...(contactId && { contactId }),
          ...(creativeId && { creativeId }),
          ...(surveyState.distributionId && { distributionId: surveyState.distributionId }),
          // Only a distribution's link keeps a source; a host page's own `?source=` says nothing about it.
          ...(surveyState.distributionId && { source: readSourceParam() }),
        });

        if (!display.ok) {
          // @ts-expect-error -- display.error is of type ApiErrorResponse
          throw new Error(display.error);
        }

        surveyState.updateDisplayId(display.data.id);
        responseQueue.updateSurveyState(surveyState);
        // Only on this run's progress (no display yet, its own response ID): another run in this
        // browser may have saved since (ENG-6864).
        await persistSurveyStateSnapshot(
          { displayId: display.data.id },
          { displayId: null, responseId: surveyState.responseId }
        );

        if (onDisplayCreated) {
          void onDisplayCreated();
        }
      } catch (err) {
        console.error("error creating display: ", err);
      }
    }
  }, [
    apiClient,
    surveyState,
    responseQueue,
    survey.id,
    userId,
    contactId,
    creativeId,
    onDisplayCreated,
    isPreviewMode,
    onDisplay,
    persistSurveyStateSnapshot,
  ]);

  // Create display on mount. When offline persistence is enabled, wait for progress
  // restoration so we can skip creating a new display if a session was restored.
  const displayCreatedRef = useRef(false);

  // Set once the display exists (or never will, outside a real deployment), so a screen-out before
  // the first question creates its response against that display (ENG-6932).
  const [isDisplaySettled, setIsDisplaySettled] = useState(false);

  // A finish on load (a screen-out, or every block hidden) is sent at most once, and never for a
  // session resumed from offline progress.
  const screenOutHandledRef = useRef(false);

  // Every block was passed over by show-if as the survey opened (ENG-6931): the finish to send once
  // the display has settled.
  const [allHiddenFinish, setAllHiddenFinish] = useState<TFinishOnLoad | null>(null);

  // A rule marked the response Low quality (ENG-6933): the next write carries `markLowQuality: true`,
  // once per response (see `low-quality-flag.ts`). Saved with offline progress, so a resumed session
  // does not send it again. A rule before the first question raises it as the survey loads
  // (ENG-6952), so it rides on the first write, or on a screen-out's finished response.
  const lowQualityFlagRef = useRef<TLowQualityFlag>(
    startLowQualityFlag(startOutcome.markLowQuality || continued?.markLowQuality === true)
  );

  useEffect(() => {
    if (offlinePersistEnabled && !progressRestored) return;

    // If we restored a session that already has a displayId, skip creating a new one.
    if (offlinePersistEnabled && surveyState?.displayId) {
      displayCreatedRef.current = true;
      return;
    }

    if (displayCreatedRef.current) return;
    displayCreatedRef.current = true;

    // Continuing is the same respondent, not another Display (ADR 0121).
    if (isContinuing && !isPreviewMode) {
      setIsDisplaySettled(true);
    } else if (appUrl && workspaceId) {
      void createDisplay().finally(() => setIsDisplaySettled(true));
    } else {
      void onDisplay?.();
      setIsDisplaySettled(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, or once after restore for offline
  }, [progressRestored]);
  return { isDisplaySettled, screenOutHandledRef, allHiddenFinish, setAllHiddenFinish, lowQualityFlagRef };
}
