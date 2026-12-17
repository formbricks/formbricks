import { atom } from "jotai";
import type { TTestRunFailure } from "@/modules/ee/workflows/lib/test-run";

/** Why a Test run did not start or failed: a refusal, or the draft could not be saved first. */
export type TWorkflowTestRunFailure = TTestRunFailure | "unsaved";

/**
 * The latest Test run started from this workflow's header or Runs view (review point 1). UI state
 * only: the run itself lives in the TanStack Query cache under `workflowRunKeys.detail(runId)`. Kept
 * in the editor's Jotai store, which the Editor and Runs tabs share, so a run started in the Editor
 * shows up in Runs, and the Runs view's test panel knows a run is in flight whichever button started it.
 */
export interface TEditorTestRunState {
  isRunning: boolean;
  /** The last Test run that came back; the Runs view selects it once. */
  runId: string | null;
  /** A Response completed workflow, saved and waiting for a response to be picked. */
  isPickingResponse: boolean;
  failure: TWorkflowTestRunFailure | null;
  error: unknown;
}

export const EMPTY_TEST_RUN_STATE: TEditorTestRunState = {
  isRunning: false,
  runId: null,
  isPickingResponse: false,
  failure: null,
  error: null,
};

export const editorTestRunAtom = atom<TEditorTestRunState>(EMPTY_TEST_RUN_STATE);

/**
 * A Test run that came back and the Runs view has not shown yet. The Runs view selects it under Test
 * runs and clears it, so a run that finished before the page mounted still shows, and one already
 * shown is not selected again on a later visit.
 */
export const testRunToShowAtom = atom<string | null>(null);

/**
 * The run a canvas marks. The editor's canvas never shows one (runs are read in the Runs view); the
 * Runs view's read-only canvas sets it in its own store.
 */
export const canvasRunIdAtom = atom<string | null>(null);

/**
 * The test form in the popover under the header's Test (the test input and "Run test"), open or
 * closed. In the editor store, so it can be opened from either tab, e.g. by "Use as test input".
 */
export const isTestFormOpenAtom = atom(false);

/** Bumped to ask the test form to focus "Run test" once it shows. */
export const testFormFocusRequestAtom = atom(0);

/** The Runs view's left panel (the runs list), collapsed to its pill or not. */
export const isRunsListCollapsedAtom = atom(false);

/** Opens the test form's popover and asks for "Run test" to be focused: what the header's Test does. */
export const openTestFormAtom = atom(null, (_get, set) => {
  set(isTestFormOpenAtom, true);
  set(testFormFocusRequestAtom, (request) => request + 1);
});

/**
 * Whether the test form shows: opened by hand, or held open while a run waits for a response to be
 * picked or explains why it didn't start.
 */
export const isTestFormShownAtom = atom((get) => {
  const testRun = get(editorTestRunAtom);
  return get(isTestFormOpenAtom) || testRun.isPickingResponse || testRun.failure !== null;
});

/** Closes the test form, with the pick it waited for and the failure it explained. */
export const closeTestFormAtom = atom(null, (get, set) => {
  set(isTestFormOpenAtom, false);
  const testRun = get(editorTestRunAtom);
  if (!testRun.isRunning)
    set(editorTestRunAtom, { ...testRun, isPickingResponse: false, failure: null, error: null });
});
