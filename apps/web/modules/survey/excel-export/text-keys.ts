import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TExcelExportRead } from "./read";

/** Why a language column is left out of the survey, reported as `sheet_language_skipped`. */
export type TSkippedLanguageCause = "not_in_survey" | "duplicate";

/**
 * Where each of the sheet's language columns goes in the survey: `default` for the default language's
 * text, a code for a translation, or `null` when it is left out, with the cause in `skipped`: a language
 * the survey no longer has, or one an earlier column already writes (two columns for the default text,
 * say), which never silently overwrites it. Both formats are read with the default language first, so the
 * first column is the default's whenever the survey has no languages, or still has that one as its default.
 */
export const getTextKeys = (
  read: TExcelExportRead,
  survey: TSurvey
): { keys: Map<string, string | null>; skipped: { code: string; cause: TSkippedLanguageCause }[] } => {
  const defaultCode = survey.languages.find((language) => language.default)?.language.code;
  const codes = new Set(survey.languages.map(({ language }) => language.code));
  const keys = new Map<string, string | null>();
  const skipped: { code: string; cause: TSkippedLanguageCause }[] = [];
  const taken = new Set<string>();
  read.languages.forEach(({ code, column }, index) => {
    // A column not found writes nothing, so it takes no text from a later one (`column_missing`).
    if (column === null) {
      keys.set(code, null);
      return;
    }
    const isDefault =
      code === "default" || code === defaultCode || (index === 0 && survey.languages.length === 0);
    let key: string | null = null;
    if (isDefault) key = "default";
    else if (codes.has(code)) key = code;
    if (key !== null && taken.has(key)) {
      keys.set(code, null);
      skipped.push({ code, cause: "duplicate" });
      return;
    }
    keys.set(code, key);
    if (key === null) skipped.push({ code, cause: "not_in_survey" });
    else taken.add(key);
  });
  return { keys, skipped };
};
