import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TEditorHistory, mapHistory } from "@/lib/editor-history";

/** One entry of the survey editor's history: the survey on the far side of a step. */
export interface TSurveyStep {
  survey: TSurvey;
  /** Whether the step is a whole group of changes, e.g. an AI translation of every language. */
  isGroup: boolean;
}

/** Which segment a survey points at: its id (`temp` for one not created yet), or null for none. */
const segmentKey = (segment: TSurvey["segment"]): string | null => segment?.id ?? null;

/**
 * The segment a survey on the replaced segment takes. It keeps its own filters, so undo still
 * restores the targeting as it was then. A snapshot on the server's segment takes its identity. An app
 * snapshot whose private segment the server deleted takes a temporary one (the next save creates it
 * again), since the targeting card needs a segment on an app survey. Any other snapshot takes none.
 */
export const adoptSegment = (snapshot: TSurvey, adopted: TSurvey["segment"]): TSurvey["segment"] => {
  const own = snapshot.segment;
  if (adopted) return own ? { ...adopted, filters: own.filters } : adopted;
  if (snapshot.type !== "app" || !own) return null;
  return { ...own, id: "temp", isPrivate: true, surveys: [snapshot.id] };
};

/**
 * The undo history after the server replaced the survey's segment (`replaced` → `adopted`): a save
 * created a private segment from a `temp` one, or deleted the private segment when the survey became
 * a link survey. Every snapshot that still points at the replaced segment points at the server's
 * instead. Undoing back to it would send a segment that is gone (the save then fails until a reload)
 * or create a second private segment. Snapshots on another segment, an author's own choice, are kept.
 */
export const withAdoptedSegment = (
  history: TEditorHistory<TSurveyStep>,
  replaced: TSurvey["segment"],
  adopted: TSurvey["segment"]
): TEditorHistory<TSurveyStep> => {
  const replacedKey = segmentKey(replaced);
  if (replacedKey === segmentKey(adopted)) return history;
  return mapHistory(history, (step) =>
    segmentKey(step.survey.segment) === replacedKey
      ? { ...step, survey: { ...step.survey, segment: adoptSegment(step.survey, adopted) } }
      : step
  );
};
