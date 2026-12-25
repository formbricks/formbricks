import {
  coerceToEmbeddedDataType,
  getComputedEmbeddedFields,
} from "@formbricks/types/embedded-data-resolver";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc, TResponseVariables } from "@formbricks/types/responses";
import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import { ApiClient } from "@/lib/api-client";
import { type ProgressOwner, type SerializedSurveyState, getSurveyProgress } from "@/lib/offline-storage";
import { isFinishedBlockId } from "@/lib/survey-navigation";
import { SurveyState } from "@/lib/survey-state";

/**
 * Whether a saved response ID, or one later recovered from the saved display, must stay off the
 * ending: marked unproven, or saved before ownership was tracked (ENG-6864).
 */
const isSnapshotOwnerUnproven = (snapshot: SerializedSurveyState): boolean =>
  snapshot.ownerUnproven === true ||
  ((Boolean(snapshot.responseId) || Boolean(snapshot.displayId)) && snapshot.ownerTracked !== true);

export const restoreSurveyStateFromSnapshot = (
  surveyState: SurveyState,
  snapshot: SerializedSurveyState,
  progress: {
    responseData: TResponseData;
    ttc: TResponseTtc;
    currentVariables: TResponseVariables;
  }
): void => {
  surveyState.restoredFromProgress = true;
  if (snapshot.responseId) surveyState.updateResponseId(snapshot.responseId);
  if (isSnapshotOwnerUnproven(snapshot)) surveyState.responseOwnerUnproven = true;
  if (snapshot.displayId) surveyState.updateDisplayId(snapshot.displayId);
  if (snapshot.userId) surveyState.updateUserId(snapshot.userId);
  if (snapshot.contactId) surveyState.updateContactId(snapshot.contactId);
  if (snapshot.singleUseId) surveyState.singleUseId = snapshot.singleUseId;
  surveyState.disableBootstrapResponseCreate();
  surveyState.responseAcc = {
    ...snapshot.responseAcc,
    data: progress.responseData,
    ttc: progress.ttc,
    variables: progress.currentVariables,
    displayId: snapshot.displayId ?? snapshot.responseAcc.displayId,
  };
};

export type TSurveyProgress = NonNullable<Awaited<ReturnType<typeof getSurveyProgress>>>;

/** Saved progress older than this (24 hours) is stale and discarded. */
export const PROGRESS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Whether saved progress belongs to a session that is already over: on an ending card, or with its
 * response finished. The "end" sentinel counts as an ending card here: a survey with no endings
 * defined finishes on it, so restoring onto it would resume a session that is already over.
 */
export const isFinishedProgress = (
  localSurvey: TJsWorkspaceStateSurvey,
  progress: TSurveyProgress
): boolean =>
  isFinishedBlockId(localSurvey, progress.blockId) ||
  isStoredFlagEnabled(progress.surveyStateSnapshot?.responseAcc?.finished);

/** Whether the saved blockId still exists in the current survey. */
export const progressBlockExists = (localSurvey: TJsWorkspaceStateSurvey, blockId: string): boolean =>
  blockId === "start" ||
  blockId === "end" ||
  localSurvey.blocks.some((b) => b.id === blockId) ||
  localSurvey.endings.some((e) => e.id === blockId);

/**
 * For a resumed display with no response id: finds the response the display already created, or
 * lets the next write create one.
 */
export const recoverResponseIdFromDisplay = async (
  surveyState: SurveyState,
  displayId: string | null | undefined,
  apiClient: ApiClient | null,
  persistSurveyStateSnapshot: (
    snapshotPatch: Partial<SerializedSurveyState>,
    owner?: ProgressOwner
  ) => Promise<void>
): Promise<void> => {
  if (!displayId || !apiClient) {
    surveyState.enableBootstrapResponseCreate();
    return;
  }

  const responseLookup = await apiClient.getResponseIdByDisplayId(displayId);

  if (responseLookup.ok && responseLookup.data.responseId) {
    surveyState.updateResponseId(responseLookup.data.responseId);
    // Only on this display's progress: another run may have saved newer progress meanwhile (ENG-6864).
    await persistSurveyStateSnapshot({ responseId: responseLookup.data.responseId }, { displayId });
  } else if (responseLookup.ok) {
    surveyState.enableBootstrapResponseCreate();
  } else if (responseLookup.error.status === 404) {
    surveyState.updateDisplayId(null);
    surveyState.enableBootstrapResponseCreate();
    await persistSurveyStateSnapshot({ displayId: null }, { displayId });
  } else {
    console.error("Formbricks: Failed to recover responseId from displayId", {
      displayId,
      error: responseLookup.error,
    });
    surveyState.enableBootstrapResponseCreate();
  }
};

export interface VariableStackEntry {
  questionId: string;
  variables: TResponseVariables;
}

// Close-button and language-switch hover tint. Read through a variable so the dark palette can
// replace it; light mode resolves to the same literal as before (ENG-2939).
export const getHoverColor = (styling: SurveyContainerProps["styling"]) =>
  `var(--fb-hover-bg-color, ${styling.inputBgColor?.light ?? "#f8fafc"})`;

/**
 * The computed fields seeded from their definitions in the EmbeddedData tables (ENG-1837).
 *
 * Provably the variable's declared value for every field derived from the legacy shape:
 * ZSurveyVariable pins a number variable to a number and a text one to a string, and both are
 * pass-throughs here (see the seeding test in embedded-data-mapping.test.ts). A true/false field
 * (ENG-6973) is seeded with its boolean default; a date's default is its ISO string.
 */
export const seedComputedVariables = (
  embeddedFields: TJsWorkspaceStateSurvey["embeddedFields"]
): TResponseVariables =>
  getComputedEmbeddedFields({ embeddedFields }).reduce<TResponseVariables>((acc, { field, link }) => {
    const seed = coerceToEmbeddedDataType(field.defaultValue, field.dataType);
    if (seed !== undefined) acc[link.storageKey] = seed;
    return acc;
  }, {});
