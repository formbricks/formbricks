import type { Language } from "@formbricks/database/prisma-browser";
import { CANONICAL_LANGUAGE_CODES, normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import type { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { clipEcho } from "./format";
import type {
  TTranslationsIssue,
  TTranslationsLanguageColumn,
  TTranslationsPreviewLanguage,
  TTranslationsPreviewRead,
} from "./types";
import { TranslationsPreviewError } from "./types";

/**
 * Matching the workbook's language columns to the survey and the workspace (ENG-4009). A column is the
 * survey's existing language, a workspace language the survey lacks, a language the workspace can create,
 * or blocked; an empty new column adds nothing.
 */

const comparableCode = (code: string): string => (normalizeLanguageCode(code) ?? code).trim().toLowerCase();

const matchingByCode = <T>(
  items: readonly T[],
  codeOf: (item: T) => string,
  column: TTranslationsLanguageColumn
): T | null => {
  const wanted = column.code.trim().toLowerCase();
  const exact = items.find((item) => codeOf(item).trim().toLowerCase() === wanted);
  if (exact) return exact;
  const canonical = comparableCode(column.canonicalCode);
  return items.find((item) => comparableCode(codeOf(item)) === canonical) ?? null;
};

const surveyLanguageOf = (survey: TSurvey, column: TTranslationsLanguageColumn): TSurveyLanguage | null =>
  matchingByCode(survey.languages, ({ language }) => language.code, column);

const workspaceLanguageOf = (
  workspaceLanguages: readonly Language[],
  column: TTranslationsLanguageColumn
): Language | null => matchingByCode(workspaceLanguages, ({ code }) => code, column);

const hasAnyText = (read: TTranslationsPreviewRead, column: TTranslationsLanguageColumn): boolean =>
  read.rows.some((row) => (row.cells[column.code]?.raw ?? "").trim() !== "");

type TLanguageMappingContext = {
  localSurvey: TSurvey;
  read: TTranslationsPreviewRead;
  workspaceLanguages: readonly Language[];
  canManageWorkspace: boolean;
  issues: TTranslationsIssue[];
};

const columnBase = (column: TTranslationsLanguageColumn) => ({
  code: column.code,
  canonicalCode: column.canonicalCode,
  header: column.header,
  isDefault: column.isDefault,
});

/**
 * Whether the file's default column names the survey's current default language. A changed default
 * leaves the file's translations valid by language code, but its source column is no longer the source
 * text, so the caller skips source changes and warns instead of refusing the translator's work.
 */
const fileDefaultMatches = (
  localSurvey: TSurvey,
  defaultColumn: TTranslationsLanguageColumn,
  issues: TTranslationsIssue[]
): boolean => {
  const surveyDefault = localSurvey.languages.find(({ default: isDefault }) => isDefault);
  if (!surveyDefault) return true;
  const matchesDefault =
    defaultColumn.code.trim().toLowerCase() === surveyDefault.language.code.trim().toLowerCase() ||
    comparableCode(defaultColumn.canonicalCode) === comparableCode(surveyDefault.language.code);
  if (!matchesDefault) {
    issues.push({
      code: "default_language_changed",
      severity: "warning",
      language: defaultColumn.code,
      params: { file: clipEcho(defaultColumn.code), survey: clipEcho(surveyDefault.language.code) },
    });
  }
  return matchesDefault;
};

const mapNonDefaultColumn = ({
  localSurvey,
  read,
  workspaceLanguages,
  canManageWorkspace,
  issues,
  column,
}: TLanguageMappingContext & { column: TTranslationsLanguageColumn }): TTranslationsPreviewLanguage => {
  const base = { ...columnBase(column), isDefault: false };
  const surveyLanguage = surveyLanguageOf(localSurvey, column);
  if (surveyLanguage) {
    if (surveyLanguage.default) {
      issues.push({
        code: "language_skipped",
        severity: "warning",
        language: column.code,
        params: { header: clipEcho(column.header), reason: "survey_default" },
      });
      return { ...base, status: "blocked" };
    }
    return { ...base, status: "existing", surveyCode: surveyLanguage.language.code };
  }

  if (!hasAnyText(read, column)) {
    issues.push({
      code: "language_empty",
      severity: "info",
      language: column.code,
      params: { code: column.canonicalCode },
    });
    return { ...base, status: "empty" };
  }

  const workspaceLanguage = workspaceLanguageOf(workspaceLanguages, column);
  if (workspaceLanguage) {
    issues.push({
      code: "language_added_to_survey",
      severity: "info",
      language: column.code,
      params: { code: workspaceLanguage.code },
    });
    return { ...base, status: "add-to-survey", workspaceLanguage };
  }

  const creatable = CANONICAL_LANGUAGE_CODES.includes(column.canonicalCode);
  if (canManageWorkspace && creatable) {
    issues.push({
      code: "language_added_to_workspace",
      severity: "info",
      language: column.code,
      params: { code: column.canonicalCode },
    });
    return { ...base, status: "create-in-workspace" };
  }

  // A canonical code the catalog does not curate (a CLDR fallback such as `nso-ZA`) cannot be created
  // here: promising it in the preview would turn into a skipped language at Apply. No manager can add
  // it either, so it is unsupported whoever is looking.
  issues.push({
    code: "language_not_in_workspace",
    severity: "warning",
    language: column.code,
    params: { code: column.canonicalCode, reason: creatable ? "missing" : "unsupported" },
  });
  return { ...base, status: "blocked" };
};

/** A language the survey has but the file has no column for is left as it is. Say so once. */
const addRemovedLanguageIssues = (
  localSurvey: TSurvey,
  read: TTranslationsPreviewRead,
  issues: TTranslationsIssue[]
): void => {
  for (const { language, default: isDefault } of localSurvey.languages) {
    if (isDefault) continue;
    const surveyCode = comparableCode(language.code);
    // The same rule as `matchingByCode`: a column counts as the language by either the code it writes
    // or its canonical form, so a column matched as existing is never also reported as removed.
    const present = read.languages.some(
      (column) =>
        comparableCode(column.code) === surveyCode || comparableCode(column.canonicalCode) === surveyCode
    );
    if (!present) {
      issues.push({
        code: "removed_language",
        severity: "info",
        language: language.code,
        params: { code: language.code },
      });
    }
  }
};

export const buildLanguageMappings = (
  context: TLanguageMappingContext
): { languages: TTranslationsPreviewLanguage[]; defaultMatches: boolean } => {
  const defaultColumn = context.read.languages.find(({ isDefault }) => isDefault);
  if (!defaultColumn) {
    throw new TranslationsPreviewError("no_default_language", "The file has no default-language column");
  }
  const defaultMatches = fileDefaultMatches(context.localSurvey, defaultColumn, context.issues);

  const languages = context.read.languages.map((column) =>
    column.isDefault
      ? { ...columnBase(column), status: "existing" as const, surveyCode: "default" }
      : mapNonDefaultColumn({ ...context, column })
  );
  addRemovedLanguageIssues(context.localSurvey, context.read, context.issues);
  return { languages, defaultMatches };
};

export const languageKeyOf = (mapping: TTranslationsPreviewLanguage): string | null => {
  if (mapping.status === "existing") return mapping.surveyCode ?? null;
  if (mapping.status === "add-to-survey") return mapping.workspaceLanguage?.code ?? null;
  if (mapping.status === "create-in-workspace") return mapping.canonicalCode;
  return null;
};
