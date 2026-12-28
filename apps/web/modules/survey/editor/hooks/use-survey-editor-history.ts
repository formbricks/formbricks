"use client";

import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  EMPTY_HISTORY,
  type TEditorHistory,
  getHistoryShortcut,
  isInDialog,
  recordEdit,
  redoStep,
  startsNewStep,
  undoStep,
} from "@/lib/editor-history";
import { isDeepEqualIgnoringUndefined } from "@/lib/utils/object";
import { withAdoptedSegment } from "@/modules/survey/editor/lib/history-segment";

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
 * server answer goes through `setLocalSurveyFromServer`. When that answer replaces the segment (a
 * private one created or deleted), the snapshots that held the old one take the server's, so no undo
 * sends a segment that is gone. A write that leaves the survey structurally unchanged (a card's mount
 * effect writing back what is there) is no step either. The history resets when another survey loads.
 *
 * The shortcuts are left alone inside dialogs and popovers, which cover the survey they would change.
 *
 * `revision` changes on every undo and redo. A few fields read the survey only when they mount (the
 * rich-text editors, the styling form) and re-read it when it changes.
 */
export const useSurveyEditorHistory = ({
  localSurvey,
  setLocalSurvey,
  canEdit,
}: TUseSurveyEditorHistoryProps) => {
  const [history, setHistory] = useState<TEditorHistory<TSurvey>>(EMPTY_HISTORY);
  const [revision, setRevision] = useState(0);
  const previous = useRef<TSurvey | null>(null);
  // Values written by an undo or a redo, or by the server: the effect below moves past them without a step.
  const unrecorded = useRef(new WeakMap<TSurvey, "history" | "server">());

  useEffect(() => {
    const last = previous.current;
    previous.current = localSurvey;
    if (!localSurvey || last === localSurvey) return;
    // The first survey (or another one) is the baseline, not an edit.
    if (last?.id !== localSurvey.id) {
      setHistory(EMPTY_HISTORY);
      return;
    }
    const source = unrecorded.current.get(localSurvey);
    if (source === "server") {
      const replaced = last.segment;
      const adopted = localSurvey.segment;
      setHistory((recorded) => withAdoptedSegment(recorded, replaced, adopted));
      return;
    }
    if (source === "history") return;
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
        if (next !== current) unrecorded.current.set(next, "server");
        return next;
      });
    },
    [setLocalSurvey]
  );

  const apply = useCallback(
    (step: typeof undoStep<TSurvey>) => {
      if (!canEdit || !localSurvey) return;
      const result = step(history, localSurvey);
      if (!result) return;
      // Undo edits, but keep the server's record of numbers already assigned by a save.
      const restored = { ...result.value, highestQuestionNumber: localSurvey.highestQuestionNumber };
      unrecorded.current.set(restored, "history");
      setHistory(result.history);
      setLocalSurvey(restored);
      setRevision((count) => count + 1);
    },
    [canEdit, history, localSurvey, setLocalSurvey]
  );
  const undo = useCallback(() => apply(undoStep), [apply]);
  const redo = useCallback(() => apply(redoStep), [apply]);

  useEffect(() => {
    if (!canEdit) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isInDialog(event.target)) return;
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
  };
};
