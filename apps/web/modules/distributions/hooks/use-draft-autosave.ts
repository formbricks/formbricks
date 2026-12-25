"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const AUTOSAVE_DELAY_MS = 1000;

export type TAutosaveState = "idle" | "pending" | "saving" | "saved" | "failed" | "blocked";

type TPatch = Record<string, unknown>;

/**
 * Saves a draft on its own: a change waits until the author stops typing, then goes out as one save.
 * `patch` is what a save would send now (empty when the stored draft matches the form), so a save that
 * lands empties it. A refused save waits for the next edit rather than retrying the same refusal, and a
 * form the API would refuse (`isBlocked`) is never sent. `flush` saves the waiting change at once, for the
 * steps that need the draft stored first (Publish, Back).
 */
export const useDraftAutosave = ({
  enabled,
  patch,
  isBlocked,
  save,
}: {
  enabled: boolean;
  patch: TPatch;
  isBlocked: boolean;
  save: (patch: TPatch) => Promise<unknown>;
}) => {
  const patchKey = JSON.stringify(patch);
  const hasChanges = patchKey !== "{}";
  const [isSaving, setIsSaving] = useState(false);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; error: Error } | null>(null);
  const latest = useRef({ patch, patchKey, save });
  useEffect(() => {
    latest.current = { patch, patchKey, save };
  });
  const inFlight = useRef<Promise<boolean> | null>(null);

  // `expectedKey` is the form a debounce was waiting on; a newer edit has its own timer, so that one goes.
  const run = useCallback((expectedKey?: string): Promise<boolean> => {
    if (inFlight.current) return inFlight.current;
    const { patch: sent, patchKey: sentKey, save: send } = latest.current;
    if (expectedKey !== undefined && expectedKey !== sentKey) return Promise.resolve(false);
    setIsSaving(true);
    const attempt = send(sent)
      .then(() => {
        setSavedKey(sentKey);
        setFailure(null);
        return true;
      })
      .catch((error: unknown) => {
        setFailure({ key: sentKey, error: error instanceof Error ? error : new Error(String(error)) });
        return false;
      })
      .finally(() => {
        inFlight.current = null;
        setIsSaving(false);
      });
    inFlight.current = attempt;
    return attempt;
  }, []);

  const isRefused = failure?.key === patchKey;
  const isJustSaved = savedKey === patchKey;
  const shouldSave = enabled && hasChanges && !isBlocked && !isSaving && !isRefused && !isJustSaved;

  useEffect(() => {
    if (!shouldSave) return undefined;
    const timer = setTimeout(() => void run(patchKey), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [shouldSave, patchKey, run]);

  const flush = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) await inFlight.current;
    const { patchKey: key } = latest.current;
    if (key === "{}") return true;
    if (isBlocked) return false;
    return run();
  }, [isBlocked, run]);

  let state: TAutosaveState = savedKey === null ? "idle" : "saved";
  if (isSaving) state = "saving";
  else if (isRefused) state = "failed";
  else if (hasChanges && isBlocked) state = "blocked";
  else if (hasChanges && !isJustSaved) state = "pending";

  return { state, error: isRefused ? failure.error : null, flush };
};
