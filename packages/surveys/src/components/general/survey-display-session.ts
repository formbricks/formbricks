import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { clearSignatureDrafts, createSignatureDraftStore } from "@/lib/signature-answer";
import { type CardVisit, createSurveySubmissionGuard } from "@/lib/survey-submission";
import type { useSurveyStartState } from "./survey-start-state";

let displayCounter = 0;

type TUseSurveyDisplaySessionInputs = Readonly<{
  readonly onResponseCreated: SurveyContainerProps["onResponseCreated"];
  readonly firstCardId: ReturnType<typeof useSurveyStartState>["firstCardId"];
}>;

export function useSurveyDisplaySession(inputs: TUseSurveyDisplaySessionInputs) {
  const { onResponseCreated, firstCardId } = inputs;
  // `onResponseCreateOrUpdate` runs on every question submit, but a response is only *created* on the
  // first submit — later submits update it. `onResponseCreated` must therefore fire once, not per
  // question, otherwise a 5-question survey triggers 5 downstream `/user` refreshes in js-core.
  //
  // Fired from the queue's server-ack seam below (not at enqueue time) so it can carry the persisted
  // `responseId` — the id is minted by the server, so an event that carries it can only fire after
  // the ack (ENG-1846). Same post-ack semantics as `onDisplayCreated`, which fires after
  // createDisplay. Preview mode never reaches the queue and fires this without an id at submit time.
  const responseCreatedRef = useRef(false);

  // Signature drawings, kept here (not in the card) so Back and the card window do not lose them.
  const [signatureDrafts] = useState(createSignatureDraftStore);
  const signatureDraftsRef = useRef(signatureDrafts);

  // Dropped when the survey finishes and when it unmounts: a drawing or typed name does not outlive its response.
  useEffect(() => {
    const drafts = signatureDraftsRef.current;
    return () => {
      clearSignatureDrafts(drafts);
    };
  }, []);

  const triggerResponseCreatedOnce = useCallback(
    (responseId?: string) => {
      if (responseCreatedRef.current) return;
      responseCreatedRef.current = true;
      void onResponseCreated?.(responseId);
    },
    [onResponseCreated]
  );

  // One per mounted display, so the queue shared by this display's ResponseQueue instances is not the
  // one an earlier display of the same survey left behind.
  const displayKeyRef = useRef<string | null>(null);

  displayKeyRef.current ??= String(++displayCounter);

  // Block-based navigation: track current block ID instead of question ID
  // The welcome card, a start-at block, or wherever the rules before the first question sent the
  // respondent — an ending for a screen-out (see `startOutcome`).
  const [submissionGuard] = useState(() => createSurveySubmissionGuard(firstCardId));

  const [cardVisit, setCardVisit] = useState<CardVisit>(submissionGuard.current);

  const blockId = cardVisit.blockId;

  // Invalidate outgoing handlers synchronously, before Preact renders the next card. Every navigation
  // (including Back, preview resets and offline restoration) starts a fresh visit, even to the same id.
  const setBlockId = useCallback(
    (nextBlockId: string) => setCardVisit(submissionGuard.navigate(nextBlockId)),
    [submissionGuard]
  );
  return {
    signatureDraftsRef,
    signatureDrafts,
    triggerResponseCreatedOnce,
    displayKeyRef,
    submissionGuard,
    cardVisit,
    blockId,
    setBlockId,
  };
}
