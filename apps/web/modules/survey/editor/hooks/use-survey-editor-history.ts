"use client";

import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  EMPTY_HISTORY,
  type TEditorHistory,
  extendStep,
  getHistoryShortcut,
  isInDialog,
  recordEdit,
  redoStep,
  startsNewStep,
  undoStep,
  withNewStep,
} from "@/lib/editor-history";
import { isDeepEqualIgnoringUndefined } from "@/lib/utils/object";
import { type TSurveyStep, withAdoptedSegment } from "@/modules/survey/editor/lib/history-segment";

type TUseSurveyEditorHistoryProps = {
  localSurvey: TSurvey | null;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey | null>>;
  /** False while the survey must not change (a save or publish in flight): no undo, redo or shortcut. */
  canEdit: boolean;
  /** Told of every undo and redo, e.g. to say what a step that holds many changes took back. */
  onStepApplied?: (applied: TAppliedStep) => void;
};

export type TAppliedStep = {
  action: "undo" | "redo";
  /** Whether the step was recorded while `setIsGrouped(true)` held. */
  isGroup: boolean;
  from: TSurvey;
  to: TSurvey;
  /** Redoes from whatever the history holds when it is called. */
  redo: () => void;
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
 * A change that must be a step of its own, however quickly it follows the last one, calls `startStep`
 * first. While `setIsGrouped(true)` holds, everything recorded is one step, however long it takes: a
 * session in the Translations dialog, or an AI translation of every language. Undo and redo wait for it
 * to end.
 *
 * `revision` changes on every undo and redo. A few fields read the survey only when they mount (the
 * rich-text editors, the styling form) and re-read it when it changes.
 */
export const useSurveyEditorHistory = ({
  localSurvey,
  setLocalSurvey,
  canEdit,
  onStepApplied,
}: TUseSurveyEditorHistoryProps) => {
  const [history, setHistory] = useState<TEditorHistory<TSurveyStep>>(EMPTY_HISTORY);
  const [revision, setRevision] = useState(0);
  const [isGrouped, setIsGrouped] = useState(false);
  const group = useRef({ isOpen: false, hasStep: false });
  const previous = useRef<TSurvey | null>(null);
  // Values written by an undo or a redo, or by the server: the effect below moves past them without a step.
  const unrecorded = useRef(new WeakMap<TSurvey, "history" | "server">());

  useEffect(() => {
    // A change committed together with the group's end still belongs to the group, so the group closes in
    // the effect after this one.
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
    if (group.current.isOpen) {
      if (isDeepEqualIgnoringUndefined(last, current)) return;
      const extendsGroup = group.current.hasStep;
      group.current.hasStep = true;
      setHistory((recorded) =>
        extendsGroup ? extendStep(recorded, now) : recordEdit(recorded, { survey: last, isGroup: true }, now)
      );
      return;
    }
    setHistory((recorded) =>
      startsNewStep(recorded, now) && isDeepEqualIgnoringUndefined(last, current)
        ? recorded
        : recordEdit(recorded, { survey: last, isGroup: false }, now)
    );
  }, [localSurvey]);

  const startStep = useCallback(() => setHistory(withNewStep), []);

  useEffect(() => {
    if (group.current.isOpen === isGrouped) return;
    group.current = { isOpen: isGrouped, hasStep: false };
    startStep();
  }, [isGrouped, startStep]);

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

  const latestRedo = useRef(() => {});
  const apply = useCallback(
    (action: TAppliedStep["action"]) => {
      if (!canEdit || isGrouped || !localSurvey) return;
      const isUndo = action === "undo";
      // The step keeps its kind on whichever side of the present it ends up.
      const isGroup = (isUndo ? history.past.at(-1) : history.future[0])?.isGroup ?? false;
      const result = (isUndo ? undoStep : redoStep)(history, { survey: localSurvey, isGroup });
      if (!result) return;
      // Undo edits, but keep the server's record of numbers already assigned by a save.
      const restored = {
        ...result.value.survey,
        highestQuestionNumber: localSurvey.highestQuestionNumber,
      };
      unrecorded.current.set(restored, "history");
      setHistory(result.history);
      setLocalSurvey(restored);
      setRevision((count) => count + 1);
      onStepApplied?.({ action, isGroup, from: localSurvey, to: restored, redo: () => latestRedo.current() });
    },
    [canEdit, history, isGrouped, localSurvey, onStepApplied, setLocalSurvey]
  );
  const undo = useCallback(() => apply("undo"), [apply]);
  const redo = useCallback(() => apply("redo"), [apply]);
  useEffect(() => {
    latestRedo.current = redo;
  }, [redo]);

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
    canUndo: canEdit && !isGrouped && history.past.length > 0,
    canRedo: canEdit && !isGrouped && history.future.length > 0,
    revision,
    startStep,
    setIsGrouped,
    setLocalSurveyFromServer,
  };
};
