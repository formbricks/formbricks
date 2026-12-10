import { toLegacyLanguageCodes } from "@/lib/i18n/utils";

/**
 * Transitional back-compat (ENG-1067). SDK clients pick a survey's display language by matching the
 * user's language against `survey.languages` by exact code/alias — they do not canonicalize. After
 * codes were canonicalized to region-tagged BCP-47 (e.g. `de` → `de-DE`), an SDK still holding a
 * pre-canonicalization code (common for anonymous users, whose language lives only in local storage and
 * never round-trips through the server) would stop matching, and the survey would be hidden.
 *
 * So alongside each region-tagged language we expose a duplicate entry under its bare legacy code
 * (`de-DE` → `de`). The legacy entry only exists to satisfy the SDK's exact match. The shared matcher
 * (`matchSurveyLanguage` in `@formbricks/i18n-utils`) treats a stored code whose canonical form is also
 * stored as a duplicate and resolves it to that canonical sibling (ENG-3961), so new SDKs and the
 * renderer — which also re-resolves the code an old SDK hands it — always land on the canonical
 * content key, never on the legacy one no content is stored under.
 *
 * Applied to multi-language surveys only: a single-language survey skips language matching in the SDK,
 * and adding an entry would flip it to "multi-language" and could hide it. Remove once SDK clients
 * holding legacy codes have drained.
 */
export const appendLegacyLanguageCodes = <
  T extends { default: boolean; enabled: boolean; language: { code: string } },
>(
  languages: T[] | undefined
): T[] | undefined => {
  if (!languages || languages.length <= 1) return languages;

  const seenCodes = new Set(languages.map((sl) => sl.language.code.toLowerCase()));
  const legacyEntries: T[] = [];

  for (const surveyLanguage of languages) {
    // Expose every known legacy alias of this language (reverse of the canonical map), skipping any
    // real language in this survey already uses, so older clients keep matching whichever code they hold.
    for (const legacyCode of toLegacyLanguageCodes(surveyLanguage.language.code)) {
      const legacyKey = legacyCode.toLowerCase();
      if (seenCodes.has(legacyKey)) continue;
      seenCodes.add(legacyKey);
      legacyEntries.push({ ...surveyLanguage, language: { ...surveyLanguage.language, code: legacyCode } });
    }
  }

  return [...languages, ...legacyEntries];
};
