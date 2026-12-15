"use client";

import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  EMPTY_HISTORY,
  type TEditorHistory,
  getHistoryShortcut,
  recordEdit,
  redoStep,
  startsNewStep,
  undoStep,
} from "@/lib/editor-history";
import { isDeepEqualIgnoringUndefined } from "@/lib/utils/object";

type TUseSurveyEditorHistoryProps = {
  localSurvey: TSurvey | null;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey | null>>;
  /** False while the survey must not change (a save or publish in flight): no undo, redo or shortcut. */
  canEdit: boolean;
};

/**
 * Undo and redo for the survey editor's working copy, with Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z (or
 * Ctrl+Y). Every change to `localSurvey` is recorded, whichever tab made it, so the editor's many
 * setters need no wiring. Undoing writes the older survey back through `setLocalSurvey`, so the dirty
 * check, the autosave and Save see it like any edit.
 *
 * Writes that are not the author's must not become steps: the first value is the baseline, and a
 * server answer goes through `setLocalSurveyFromServer`. A write that leaves the survey structurally
 * unchanged (a card's mount effect writing back what is there) is no step either. The history resets
 * when another survey loads.
 *
 * `revision` changes on every undo and redo. Some editor fields keep their own copy of the text (the
 * rich-text editors read it only at mount), so the editor remounts its tab content on it to show what
 * the undo restored.
 */
export const useSurveyEditorHistory = ({
  localSurvey,
  setLocalSurvey,
  canEdit,
}: TUseSurveyEditorHistoryProps) => {
  const [history, setHistory] = useState<TEditorHistory<TSurvey>>(EMPTY_HISTORY);
  const [revision, setRevision] = useState(0);
  const previous = useRef<TSurvey | null>(null);
  // Values written by an undo, a redo or the server: the effect below moves past them without a step.
  const unrecorded = useRef(new WeakSet<TSurvey>());

  useEffect(() => {
    const last = previous.current;
    previous.current = localSurvey;
    if (!localSurvey || last === localSurvey) return;
    // The first survey (or another one) is the baseline, not an edit.
    if (last?.id !== localSurvey.id) {
      setHistory(EMPTY_HISTORY);
      return;
    }
    if (unrecorded.current.has(localSurvey)) return;
    const now = Date.now();
    const current = localSurvey;
    setHistory((recorded) =>
      startsNewStep(recorded, now) && isDeepEqualIgnoringUndefined(last, current)
        ? recorded
        : recordEdit(recorded, last, now)
    );
  }, [localSurvey]);

  /** Writes what the server answered (a save's stored survey, a segment it replaced) without a step. */
  const setLocalSurveyFromServer = useCallback(
    (update: SetStateAction<TSurvey>) => {
      setLocalSurvey((current) => {
        if (!current) return current;
        const next = typeof update === "function" ? update(current) : update;
        if (next !== current) unrecorded.current.add(next);
        return next;
      });
    },
    [setLocalSurvey]
  );

  /** Drops every step, so nothing undoes past this point. */
  const clearHistory = useCallback(() => setHistory(EMPTY_HISTORY), []);

  const apply = useCallback(
    (step: typeof undoStep<TSurvey>) => {
      if (!canEdit || !localSurvey) return;
      const result = step(history, localSurvey);
      if (!result) return;
      unrecorded.current.add(result.value);
      setHistory(result.history);
      setLocalSurvey(result.value);
      setRevision((count) => count + 1);
    },
    [canEdit, history, localSurvey, setLocalSurvey]
  );
  const undo = useCallback(() => apply(undoStep), [apply]);
  const redo = useCallback(() => apply(redoStep), [apply]);

  useEffect(() => {
    if (!canEdit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = getHistoryShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === "redo") redo();
      else undo();
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => globalThis.removeEventListener("keydown", onKeyDown);
  }, [canEdit, undo, redo]);

  return {
    undo,
    redo,
    canUndo: canEdit && history.past.length > 0,
    canRedo: canEdit && history.future.length > 0,
    revision,
    setLocalSurveyFromServer,
    clearHistory,
  };
};
