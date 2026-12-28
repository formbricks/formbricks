"use client";

import { type Dispatch, type SetStateAction, useState } from "react";
import { type TranslatableString } from "../lib/types";

type TDrafts = Record<string, string>;

const getStoredDraft = (s: TranslatableString, languageCode: string) => s.value[languageCode] ?? "";

/** The drafts with a stored translation added for every string they do not hold yet; the same object if none is missing. */
const addMissingDrafts = (drafts: TDrafts, strings: TranslatableString[], languageCode: string): TDrafts => {
  const missing = strings.filter((s) => !(s.path in drafts));
  if (missing.length === 0) return drafts;
  const next = { ...drafts };
  for (const s of missing) next[s.path] = getStoredDraft(s, languageCode);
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
  const [filledForLanguage, setFilledForLanguage] = useState<string | null>(null);

  // Adjusted during render rather than in an effect, so a filled modal never paints the previous drafts.
  if (!open) {
    if (filledForLanguage !== null) setFilledForLanguage(null);
  } else if (filledForLanguage !== languageCode) {
    setFilledForLanguage(languageCode);
    setDrafts(addMissingDrafts({}, strings, languageCode));
  } else {
    const withMissing = addMissingDrafts(drafts, strings, languageCode);
    if (withMissing !== drafts) setDrafts(withMissing);
  }

  return [drafts, setDrafts];
};
