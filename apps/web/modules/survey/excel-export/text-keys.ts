import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TSurveyImportPipelineIssue } from "@/modules/survey/import/core/report";
import { toReportedHeader } from "./limits";
import type { TExcelExportRead } from "./read";

/** Why a language column is left out of the survey, reported as `sheet_language_skipped`. */
type TSkippedLanguageCause = "not_in_survey" | "duplicate";

/** A `sheet_language_skipped` line; its code comes from the file in either format, so it is cut too. */
const languageSkipped = ({
  code,
  ...params
}: { code: string } & Record<string, string>): TSurveyImportPipelineIssue => ({
  code: "sheet_language_skipped",
  severity: "warning",
  params: { code: toReportedHeader(code), ...params },
});

/**
 * The `sheet_language_skipped` lines for a sheet's language columns, in this order: one not found
 * (`column_missing`), one `skipped`, a 6.2 column left unread by its header (`duplicate`), a survey
 * language two columns name, with both headers (`ambiguous`; a code the survey lacks is `not_in_survey`),
 * then the survey's languages a 6.2 export has no column for. Codes and headers come from the file, so
 * each is cut before it is echoed back.
 */
const getLanguageIssues = (
  read: TExcelExportRead,
  survey: TSurvey,
  skipped: { code: string; cause: TSkippedLanguageCause }[],
  missing: string[]
): TSurveyImportPipelineIssue[] => {
  const causes = new Map(skipped.map(({ code, cause }) => [code, cause]));
  const ambiguous = new Set(read.ambiguousColumns.map(({ code }) => code));
  // Two columns naming a code the survey lacks are no tie to settle: neither would be written anyway.
  const surveyCodes = new Set(survey.languages.map(({ language }) => language.code));
  const isSurveyCode = (code: string) =>
    surveyCodes.has(code) || (code === "default" && surveyCodes.size === 0);
  return [
    ...read.languages.flatMap(({ code, column }) => {
      if (ambiguous.has(code)) return [];
      const cause = column === null ? "column_missing" : causes.get(code);
      return cause ? [languageSkipped({ code, cause })] : [];
    }),
    ...read.ignoredColumns.map((header) => languageSkipped({ code: header, cause: "duplicate" })),
    ...read.ambiguousColumns.map(({ code, headers }) =>
      isSurveyCode(code)
        ? languageSkipped({ code, cause: "ambiguous", headers: headers.map(toReportedHeader).join(" · ") })
        : languageSkipped({ code, cause: "not_in_survey" })
    ),
    ...missing.map((code) => languageSkipped({ code, cause: "column_missing" })),
  ];
};

/**
 * Where each of the sheet's language columns goes in the survey: `default` for the default language's
 * text, a code for a translation, or `null` when it is left out: a language the survey no longer has, or
 * one an earlier column already writes (two columns for the default text, say), which never silently
 * overwrites it. A 6.2 export's survey languages no column names are reported as `column_missing`;
 * `issues` holds every such line (`getLanguageIssues`). Both formats are read with the default language
 * first, so the first column is the default's whenever the survey has no languages, or still has that one
 * as its default.
 */
export const getTextKeys = (
  read: TExcelExportRead,
  survey: TSurvey
): {
  keys: Map<string, string | null>;
  issues: TSurveyImportPipelineIssue[];
} => {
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
  // A 6.2 export names its columns in its header only, so a survey language no column writes is reported
  // as a missing column: its header was changed, or the language was added since the export, which a
  // header can't tell apart. This version's export reports only the languages its meta sheet lists.
  // A language two columns name is reported with both (`ambiguousColumns`), not as missing.
  const written = new Set(keys.values());
  const ambiguous = new Set(read.ambiguousColumns.map(({ code }) => code));
  const missing = read.listsLanguages
    ? []
    : survey.languages
        .map(({ language }) => language.code)
        .filter((code) => !ambiguous.has(code) && !written.has(code === defaultCode ? "default" : code));
  return { keys, issues: getLanguageIssues(read, survey, skipped, missing) };
};
