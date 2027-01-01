/**
 * Undo/redo for an editor that holds its document as one immutable value (a workflow definition, a
 * survey). The history keeps whole snapshots: the document before each step (`past`) and the ones an
 * undo stepped back from (`future`). The present is the editor's own state, never stored here, so the
 * editor keeps a single source of truth and undo writes back through its normal setter.
 */

/** Edits closer together than this are one undo step: typing a word, or dragging a node. */
export const HISTORY_COALESCE_MS = 800;
/** How many steps are kept. Older ones are dropped. */
export const HISTORY_LIMIT = 50;

export type TEditorHistory<T> = {
  past: T[];
  future: T[];
  /** When the last step was recorded, to merge quick successive edits into it. 0 starts a new step. */
  lastRecordedAt: number;
};

/** No steps either way. Assignable to the history of any document type. */
export const EMPTY_HISTORY: TEditorHistory<never> = { past: [], future: [], lastRecordedAt: 0 };

/** Whether an edit at `now` would add a step rather than extend the last one. */
export const startsNewStep = <T>(history: TEditorHistory<T>, now: number): boolean =>
  history.past.length === 0 || now - history.lastRecordedAt >= HISTORY_COALESCE_MS;

/**
 * Records that the document changed away from `previous`. A change within the coalesce window of the
 * last one extends that step instead of adding another, so one undo reverts a whole burst of typing.
 * Any new edit clears what could be redone.
 */
export const recordEdit = <T>(history: TEditorHistory<T>, previous: T, now: number): TEditorHistory<T> => {
  const past = startsNewStep(history, now) ? [...history.past, previous].slice(-HISTORY_LIMIT) : history.past;
  return { past, future: [], lastRecordedAt: now };
};

/** Records a change as part of the last step, however long ago that step was. */
export const extendStep = <T>(history: TEditorHistory<T>, now: number): TEditorHistory<T> => ({
  past: history.past,
  future: [],
  lastRecordedAt: now,
});

/** Closes the last step, so the next change starts a new one even within the coalesce window. */
export const withNewStep = <T>(history: TEditorHistory<T>): TEditorHistory<T> => ({
  ...history,
  lastRecordedAt: 0,
});

/** Steps back: returns the document to restore and the history after it, or null if nothing is left. */
export const undoStep = <T>(
  history: TEditorHistory<T>,
  current: T
): { value: T; history: TEditorHistory<T> } | null => {
  if (history.past.length === 0) return null;
  const value = history.past.at(-1) as T;
  return {
    value,
    history: { past: history.past.slice(0, -1), future: [current, ...history.future], lastRecordedAt: 0 },
  };
};

/** Steps forward again after an undo, or null if there is nothing to redo. */
export const redoStep = <T>(
  history: TEditorHistory<T>,
  current: T
): { value: T; history: TEditorHistory<T> } | null => {
  if (history.future.length === 0) return null;
  const [value, ...future] = history.future;
  return {
    value,
    history: { past: [...history.past, current].slice(-HISTORY_LIMIT), future, lastRecordedAt: 0 },
  };
};

/**
 * Rewrites every stored snapshot, for when the server replaces something older snapshots still hold
 * (an id it deleted, a record it created), so an undo never brings the stale value back.
 */
export const mapHistory = <T>(
  history: TEditorHistory<T>,
  rewrite: (snapshot: T) => T
): TEditorHistory<T> => ({
  ...history,
  past: history.past.map(rewrite),
  future: history.future.map(rewrite),
});

/**
 * Whether the key press happened in a dialog, popover or alert, which sit over the editor: an undo
 * there would change the survey behind them, unseen.
 */
export const isInDialog = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null;

/**
 * Keyboard undo belongs to the field being typed in (text inputs, selects, code and rich-text
 * editors), so the editor-level shortcut only applies when focus is elsewhere.
 */
export const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.closest(".cm-editor") !== null;
};

/**
 * The history action a key press asks for: Cmd/Ctrl+Z undoes, Shift+Cmd/Ctrl+Z (or Ctrl+Y) redoes.
 * Null for any other key, with Alt held, or while focus is in a field that has its own undo.
 */
export const getHistoryShortcut = (
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "target">
): "undo" | "redo" | null => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || isTypingTarget(event.target)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && !event.shiftKey && event.ctrlKey) return "redo";
  return null;
};
