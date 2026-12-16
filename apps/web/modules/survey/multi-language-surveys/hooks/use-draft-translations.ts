"use client";

import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { type TranslatableString } from "../lib/types";

type TDrafts = Record<string, string>;

const getStoredTranslation = (s: TranslatableString, languageCode: string) => s.value[languageCode] ?? "";

/** The drafts with a stored translation added for every string they do not hold yet; the same object if none is missing. */
const addMissingDrafts = (drafts: TDrafts, strings: TranslatableString[], languageCode: string): TDrafts => {
  const missing = strings.filter((s) => !(s.path in drafts));
  if (missing.length === 0) return drafts;
  const next = { ...drafts };
  for (const s of missing) next[s.path] = getStoredTranslation(s, languageCode);
  return next;
};

/**
 * The Manage translations modal's unsaved translations for one language, keyed by path.
 *
 * They are filled from the survey when the modal opens and when its language changes, and at no other time.
 * The editor hands the modal a new survey object whenever its working copy changes, and the draft autosave
 * does that on its own every time it adopts the survey's private segment (ENG-8257). Refilling on that would
 * throw away what the author typed and what Translate with AI returned. So a new survey only adds the strings
 * it brings; the drafts already there stay as they are.
 */
export const useDraftTranslations = ({
  open,
  strings,
  languageCode,
}: {
  open: boolean;
  strings: TranslatableString[];
  languageCode: string;
}): [TDrafts, Dispatch<SetStateAction<TDrafts>>] => {
  const [drafts, setDrafts] = useState<TDrafts>({});
  // The language the drafts were filled for in this opening of the modal; null while it is closed.
  const filledForLanguage = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      filledForLanguage.current = null;
      return;
    }
    if (filledForLanguage.current !== languageCode) {
      filledForLanguage.current = languageCode;
      setDrafts(addMissingDrafts({}, strings, languageCode));
      return;
    }
    setDrafts((current) => addMissingDrafts(current, strings, languageCode));
  }, [open, strings, languageCode]);

  return [drafts, setDrafts];
};
