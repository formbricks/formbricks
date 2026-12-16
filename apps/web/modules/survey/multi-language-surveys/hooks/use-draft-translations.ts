"use client";

import { type Dispatch, type SetStateAction, useState } from "react";
import { type TranslatableString } from "../lib/types";

type TDrafts = Record<string, string>;

/** Each string's draft as the survey stores it in this language. */
const getStoredDrafts = (strings: TranslatableString[], languageCode: string): TDrafts =>
  Object.fromEntries(strings.map((s) => [s.path, s.value[languageCode] ?? ""]));

/**
 * The Manage translations modal's unsaved translations for one language, keyed by path. Filled from the
 * survey while the modal is open, again whenever the strings or the language change.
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
  // What the drafts were last filled from; null while the modal is closed.
  const [filledFrom, setFilledFrom] = useState<{
    strings: TranslatableString[];
    languageCode: string;
  } | null>(null);

  // Adjusted during render rather than in an effect, so a filled modal never paints the previous drafts.
  if (!open) {
    if (filledFrom !== null) setFilledFrom(null);
  } else if (filledFrom?.strings !== strings || filledFrom.languageCode !== languageCode) {
    setFilledFrom({ strings, languageCode });
    setDrafts(getStoredDrafts(strings, languageCode));
  }

  return [drafts, setDrafts];
};
