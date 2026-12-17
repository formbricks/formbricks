"use client";

import { useEffect, useRef, useState } from "react";
import { parsePastedSample } from "@/modules/ee/workflows/lib/webhook-trigger-panel";

export const SAMPLE_SAVE_DELAY_MS = 800;

/** Sends one sample; `onSuccess` runs once it is stored. Errors are the caller's to report. */
export type TSaveJsonSample = (
  payload: Record<string, unknown>,
  callbacks: { onSuccess: () => void }
) => void;

/**
 * The text of a JSON sample editor: the Webhook trigger's expected payload, or an HTTP request step's
 * expected response body. A valid object saves a moment after typing stops.
 *
 * What was typed stays in the editor after it is saved. The stored copy comes back formatted, with its
 * keys in the database's order, so showing it instead would move the cursor to the start and drop
 * whatever was typed while the save was in flight. Only a sample chosen outside the editor (a received
 * call, a Test request's response) replaces the text, through `save`.
 */
export const useJsonSampleDraft = (saveSample: TSaveJsonSample) => {
  const [draft, setDraft] = useState<string | null>(null);
  // The latest text, for resuming its save from a callback that outlived the render it was made in.
  const latestDraft = useRef<string | null>(null);
  const updateDraft = (next: string | null) => {
    latestDraft.current = next;
    setDraft(next);
  };
  // The typed text the last save stored, so the card can tell an edit still waiting to save.
  const [savedText, setSavedText] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  };

  // Unmounting drops a save still waiting on its timer.
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    []
  );

  /** Saves a sample chosen outside the editor; the editor then shows it as stored. */
  const save = (payload: Record<string, unknown>, onSaved?: () => void) => {
    cancelPendingSave();
    saveSample(payload, {
      onSuccess: () => {
        updateDraft(null);
        setSavedText(null);
        onSaved?.();
      },
    });
  };

  const edit = (next: string) => {
    updateDraft(next);
    cancelPendingSave();
    const check = next.trim() === "" ? null : parsePastedSample(next);
    if (!check?.ok) return;
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      saveSample(check.payload, { onSuccess: () => setSavedText(next) });
    }, SAMPLE_SAVE_DELAY_MS);
  };

  /** Schedules the typed text's save again, e.g. after a reset that dropped it and then failed. */
  const resumePendingSave = () => {
    if (latestDraft.current !== null) edit(latestDraft.current);
  };

  const parsed = draft === null || draft.trim() === "" ? null : parsePastedSample(draft);
  return {
    draft,
    setDraft: updateDraft,
    parsed,
    edit,
    save,
    /** Drops a save scheduled after typing, e.g. before the sample is reset. */
    cancelPendingSave,
    resumePendingSave,
    /** Valid typed text that isn't stored yet: the card says "Saving…". */
    hasUnsavedEdit: draft !== null && parsed?.ok === true && draft !== savedText,
  };
};
