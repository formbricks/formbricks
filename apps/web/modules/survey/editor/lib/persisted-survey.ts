import type { TSurvey } from "@formbricks/types/surveys/types";

/** What a manual save in this editor stored, and the server render it was saved on top of. */
export interface TManualSave {
  /** The `survey` prop when the save answered; a refresh replaces it with a new object. */
  serverSurvey: TSurvey;
  /** The survey as the save's response returned it. */
  savedSurvey: TSurvey;
}

/**
 * The survey as the database holds it (ENG-7503).
 *
 * The editor's `survey` prop is the server's render, and a manual save only reaches it through the
 * `router.refresh()` that save starts. The save answers first, so for as long as that refresh takes
 * the prop still describes the survey from before the save, and a check against it refuses what the
 * author has just saved ("Save the survey first"). Until the prop changes, the save's own response is
 * the newer answer; once a refresh lands, the server's render is again.
 */
export const getPersistedSurvey = (serverSurvey: TSurvey, lastManualSave: TManualSave | null): TSurvey =>
  lastManualSave?.serverSurvey === serverSurvey ? lastManualSave.savedSurvey : serverSurvey;
