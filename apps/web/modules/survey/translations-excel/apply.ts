import type { Language } from "@formbricks/database/prisma-browser";
import { CANONICAL_LANGUAGE_CODES, normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { findLanguageCodesForDuplicateLabels } from "@formbricks/types/surveys/validation";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { createRecallTokenPattern, extractCompleteRecallIds } from "@/lib/utils/recall";
import { isCutToFitCell, toCellText } from "@/modules/survey/excel-export/cell-text";
import type { TSurveyText } from "@/modules/survey/lib/survey-texts";
import { isTranslationPathLocked } from "@/modules/survey/multi-language-surveys/lib/published-translation-lock";
import { setTranslationAtPathMutable } from "@/modules/survey/multi-language-surveys/lib/utils";
import { indexSurveyTextsByLocator } from "./locator";
import type { TTranslationsIssue, TTranslationsLanguageColumn, TTranslationsPreviewRead } from "./types";

/**
 * Matching a translations workbook to the editor's `localSurvey` and applying it (ENG-4009).
 *
 * The server has already parsed and sanitized the cells. This module only decides what changes: an empty
 * cell leaves the current text alone; a changed cell becomes a change; a source (default-language) cell is
 * a change only when the preview's source checkbox is on; a published option text is skipped; a language
 * column that is new is added to the survey, and, when the workspace lacks it, created there at Apply.
 */

export type TTranslationsLanguageStatus =
  | "existing"
  | "add-to-survey"
  | "create-in-workspace"
  | "blocked"
  | "empty";

export interface TTranslationsPreviewLanguage {
  /** The code the survey stores for an existing language, or the canonical code for a new one. */
  code: string;
  canonicalCode: string;
  header: string;
  isDefault: boolean;
  status: TTranslationsLanguageStatus;
  /** For an existing language: its code as the survey stores it. */
  surveyCode?: string;
  /** For a language the workspace already has. */
  workspaceLanguage?: Language;
}

export interface TTranslationsPreviewChange {
  locator: string;
  row: number;
  /** The dotted index path into `localSurvey`. */
  path: string;
  /** `default`, or the code the survey stores the translation under. */
  textKey: string;
  language: string;
  current: string;
  next: string;
  /** What to store as `default` when the text had no i18n object at all (an unset Other placeholder). */
  defaultValue: string;
  isSource: boolean;
}

export interface TTranslationsPreviewCounts {
  translations: number;
  source: number;
  languagesAdded: number;
  languagesCreated: number;
  skipped: number;
}

export interface TTranslationsPreview {
  languages: TTranslationsPreviewLanguage[];
  sourceChanges: TTranslationsPreviewChange[];
  translationChanges: TTranslationsPreviewChange[];
  issues: TTranslationsIssue[];
  counts: TTranslationsPreviewCounts;
  hasChanges: boolean;
}

/** Why the file cannot be matched to this editor state at all. */
export class TranslationsPreviewError extends Error {
  constructor(
    readonly reason: "default_language_changed" | "no_default_language",
    message: string
  ) {
    super(message);
    this.name = "TranslationsPreviewError";
  }
}

const comparableCode = (code: string): string => (normalizeLanguageCode(code) ?? code).trim().toLowerCase();

const surveyLanguageOf = (survey: TSurvey, column: TTranslationsLanguageColumn): TSurveyLanguage | null => {
  const exact = survey.languages.find(
    ({ language }) => language.code.trim().toLowerCase() === column.code.trim().toLowerCase()
  );
  if (exact) return exact;
  const canonical = comparableCode(column.canonicalCode);
  return survey.languages.find(({ language }) => comparableCode(language.code) === canonical) ?? null;
};

const workspaceLanguageOf = (
  workspaceLanguages: readonly Language[],
  column: TTranslationsLanguageColumn
): Language | null => {
  const exact = workspaceLanguages.find(
    (language) => language.code.trim().toLowerCase() === column.code.trim().toLowerCase()
  );
  if (exact) return exact;
  const canonical = comparableCode(column.canonicalCode);
  return workspaceLanguages.find((language) => comparableCode(language.code) === canonical) ?? null;
};

const hasAnyText = (read: TTranslationsPreviewRead, column: TTranslationsLanguageColumn): boolean =>
  read.rows.some((row) => (row.cells[column.code]?.raw ?? "").trim() !== "");

const recallIssue = (text: string, allowed: ReadonlySet<string>): boolean => {
  if (!text.includes("#recall:")) return false;
  const ids = extractCompleteRecallIds(text);
  // A `#recall:` left outside a complete token is a half-typed or half-deleted recall: the renderer
  // would show it literally, so it is a change like any other.
  if (text.replace(createRecallTokenPattern(), "").includes("#recall:")) return true;
  return ids.some((id) => !allowed.has(id));
};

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

/** The file must be this survey's: its default column has to name the survey's current default language. */
const assertFileDefaultMatches = (localSurvey: TSurvey, defaultColumn: TTranslationsLanguageColumn): void => {
  const surveyDefault = localSurvey.languages.find(({ default: isDefault }) => isDefault);
  if (!surveyDefault) return;
  const matchesDefault =
    defaultColumn.code.trim().toLowerCase() === surveyDefault.language.code.trim().toLowerCase() ||
    comparableCode(defaultColumn.canonicalCode) === comparableCode(surveyDefault.language.code);
  if (!matchesDefault) {
    throw new TranslationsPreviewError(
      "default_language_changed",
      "The file's default language is not this survey's default language; download the file again"
    );
  }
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
    const present = read.languages.some(
      (column) => comparableCode(column.code) === comparableCode(language.code)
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

const buildLanguageMappings = (context: TLanguageMappingContext): TTranslationsPreviewLanguage[] => {
  const defaultColumn = context.read.languages.find(({ isDefault }) => isDefault);
  if (!defaultColumn) {
    throw new TranslationsPreviewError("no_default_language", "The file has no default-language column");
  }
  assertFileDefaultMatches(context.localSurvey, defaultColumn);

  const mappings = context.read.languages.map((column) =>
    column.isDefault
      ? { ...columnBase(column), status: "existing" as const, surveyCode: "default" }
      : mapNonDefaultColumn({ ...context, column })
  );
  addRemovedLanguageIssues(context.localSurvey, context.read, context.issues);
  return mappings;
};

const languageKeyOf = (mapping: TTranslationsPreviewLanguage): string | null => {
  if (mapping.status === "existing") return mapping.surveyCode ?? null;
  if (mapping.status === "add-to-survey") return mapping.workspaceLanguage?.code ?? null;
  if (mapping.status === "create-in-workspace") return mapping.canonicalCode;
  return null;
};

type TLabelledElement = TSurveyElement & {
  choices?: { label?: TI18nString }[];
  rows?: { label?: TI18nString }[];
  columns?: { label?: TI18nString }[];
};

const labelsOfList = (entries: { label?: TI18nString }[]): TI18nString[] =>
  entries.map(({ label }) => label).filter((label): label is TI18nString => label !== undefined);

const duplicateIssuesForElement = (
  element: TLabelledElement,
  survey: TSurvey,
  changedLanguages: ReadonlySet<string>
): TTranslationsIssue[] => {
  const issues: TTranslationsIssue[] = [];
  for (const list of ["choices", "rows", "columns"] as const) {
    const entries = element[list];
    if (!entries || entries.length === 0) continue;
    const duplicates = findLanguageCodesForDuplicateLabels(labelsOfList(entries), survey.languages);
    for (const code of duplicates) {
      if (!changedLanguages.has(code)) continue;
      issues.push({
        code: "duplicate_labels",
        severity: "warning",
        language: code,
        params: { elementId: element.id, list },
      });
    }
  }
  return issues;
};

const duplicateLabelsFor = (survey: TSurvey, changedLanguages: ReadonlySet<string>): TTranslationsIssue[] => {
  const issues: TTranslationsIssue[] = [];
  for (const block of survey.blocks) {
    for (const element of block.elements as TLabelledElement[]) {
      issues.push(...duplicateIssuesForElement(element, survey, changedLanguages));
    }
  }
  return issues;
};

type TPreviewBuildContext = {
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  read: TTranslationsPreviewRead;
  languages: TTranslationsPreviewLanguage[];
  issues: TTranslationsIssue[];
  /** What a text with no stored default (the Other placeholder) gets when a translation creates it. */
  fallbackDefault: string;
};

const pushIssue = (
  issues: TTranslationsIssue[],
  issue: Omit<TTranslationsIssue, "severity"> & { severity?: TTranslationsIssue["severity"] }
): void => {
  issues.push({ severity: "warning", ...issue });
};

/** One cell as a change, or `null` when it changes nothing. Pushes the reason when it is skipped. */
const buildCellChange = ({
  row,
  mapping,
  text,
  context,
}: {
  row: TTranslationsPreviewRead["rows"][number];
  mapping: TTranslationsPreviewLanguage;
  text: TSurveyText;
  context: TPreviewBuildContext;
}): { change: TTranslationsPreviewChange; isSource: boolean } | null => {
  const { read, localSurvey, persistedSurvey, issues } = context;
  const textKey = languageKeyOf(mapping);
  if (!textKey || mapping.status === "blocked" || mapping.status === "empty") return null;

  const cell = row.cells[mapping.code];
  if (!cell || cell.raw === "") return null;
  const current = text.value?.[textKey] ?? "";
  // The sheet reader trims each cell; compare against the same transform, trimmed, so an untouched text
  // with surrounding whitespace is not reported as an edit.
  if (cell.raw === toCellText(current, read.truncatedSuffix).trim()) return null;
  // The "Other" placeholder's default is the editor's fallback, not a stored source text; the file
  // carries it so the translator sees the words, but it must not become a source edit.
  if (mapping.isDefault && !text.value) return null;
  if (isCutToFitCell(current)) {
    pushIssue(issues, {
      code: "cell_truncated",
      row: row.row,
      locator: row.locator,
      language: mapping.isDefault ? "default" : mapping.code,
    });
    return null;
  }

  const next = cell.value ?? cell.raw;
  if (next.trim() === "" || next === current) return null;
  const defaultValue = text.value?.default ?? context.fallbackDefault;
  const change: TTranslationsPreviewChange = {
    locator: row.locator,
    row: row.row,
    path: text.path,
    textKey,
    language: mapping.isDefault ? "default" : mapping.code,
    current,
    next,
    defaultValue,
    isSource: mapping.isDefault,
  };

  if (isTranslationPathLocked(localSurvey, persistedSurvey, text.path, textKey)) {
    pushIssue(issues, {
      code: "translation_locked",
      row: row.row,
      locator: row.locator,
      language: change.language,
    });
    return null;
  }
  if (mapping.isDefault) {
    pushIssue(issues, {
      code: "source_text_changed",
      severity: "info",
      row: row.row,
      locator: row.locator,
      language: "default",
    });
    return { change, isSource: true };
  }

  const allowedRecalls = new Set(extractCompleteRecallIds(text.value?.default ?? defaultValue));
  if (recallIssue(next, allowedRecalls)) {
    pushIssue(issues, {
      code: "recall_tokens_changed",
      row: row.row,
      locator: row.locator,
      language: change.language,
    });
    return null;
  }
  return { change, isSource: false };
};

const buildChanges = (
  context: TPreviewBuildContext,
  index: ReturnType<typeof indexSurveyTextsByLocator>
): { sourceChanges: TTranslationsPreviewChange[]; translationChanges: TTranslationsPreviewChange[] } => {
  const sourceChanges: TTranslationsPreviewChange[] = [];
  const translationChanges: TTranslationsPreviewChange[] = [];
  for (const row of context.read.rows) {
    const text = index.byLocator.get(row.locator);
    if (!text) {
      pushIssue(context.issues, {
        code: "locator_skipped",
        row: row.row,
        locator: row.locator,
        params: { reason: "unknown" },
      });
      continue;
    }
    for (const mapping of context.languages) {
      const result = buildCellChange({ row, mapping, text, context });
      if (!result) continue;
      (result.isSource ? sourceChanges : translationChanges).push(result.change);
    }
  }
  return { sourceChanges, translationChanges };
};

/** Keep only the languages a change actually carries, and drop their now-irrelevant "will be added" notes. */
const finaliseLanguages = (
  languages: TTranslationsPreviewLanguage[],
  translationChanges: TTranslationsPreviewChange[],
  issues: TTranslationsIssue[]
): { finalLanguages: TTranslationsPreviewLanguage[]; issues: TTranslationsIssue[] } => {
  const changedCodes = new Set(translationChanges.map(({ textKey }) => textKey));
  const finalLanguages = languages.filter((language) => {
    if (language.status === "add-to-survey") {
      return Boolean(language.workspaceLanguage && changedCodes.has(language.workspaceLanguage.code));
    }
    if (language.status === "create-in-workspace") return changedCodes.has(language.canonicalCode);
    return true;
  });
  for (const language of languages) {
    if (finalLanguages.includes(language) || language.status === "empty" || language.status === "blocked") {
      continue;
    }
    pushIssue(issues, {
      code: "language_not_applied",
      severity: "info",
      language: language.code,
      params: { code: language.canonicalCode },
    });
  }

  const finalCodes = new Set(finalLanguages.map(({ code }) => code));
  const finalCanonicalCodes = new Set(finalLanguages.map(({ canonicalCode }) => canonicalCode));
  return {
    finalLanguages,
    issues: issues.filter((issue) => {
      if (issue.code !== "language_added_to_survey" && issue.code !== "language_added_to_workspace") {
        return true;
      }
      return issue.language
        ? finalCodes.has(issue.language) || finalCanonicalCodes.has(issue.language)
        : true;
    }),
  };
};

const addValidationLanguages = (
  survey: TSurvey,
  languages: TTranslationsPreviewLanguage[],
  workspaceId: string
): void => {
  for (const language of languages) {
    if (language.status === "add-to-survey" && language.workspaceLanguage) {
      survey.languages.push({ enabled: true, default: false, language: language.workspaceLanguage });
    } else if (language.status === "create-in-workspace") {
      // A stub with the create's canonical code, so duplicate labels in a language the user is about to
      // create are checked too. The real language replaces it at Apply.
      survey.languages.push({
        enabled: true,
        default: false,
        language: {
          id: `new-${language.canonicalCode}`,
          code: language.canonicalCode,
          alias: null,
          workspaceId,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      });
    }
  }
};

/** Validate the result the same way the editor's Save does, so a duplicate label is reported in time. */
const duplicateKey = (issue: TTranslationsIssue): string =>
  `${String(issue.params?.elementId ?? "")}:${String(issue.params?.list ?? "")}:${issue.language ?? ""}`;

const applyValidationChanges = (survey: TSurvey, changes: TTranslationsPreviewChange[]): void => {
  for (const change of changes) {
    setTranslationAtPathMutable(survey, change.path, change.textKey, change.next, change.defaultValue);
  }
};

const validateDuplicateLabels = (
  localSurvey: TSurvey,
  finalLanguages: TTranslationsPreviewLanguage[],
  translationChanges: TTranslationsPreviewChange[],
  sourceChanges: TTranslationsPreviewChange[],
  issues: TTranslationsIssue[]
): void => {
  const changedLanguages = new Set(translationChanges.map(({ textKey }) => textKey));
  const sourceLanguages = new Set(sourceChanges.map(({ textKey }) => textKey));
  if (changedLanguages.size === 0 && sourceLanguages.size === 0) return;

  const validationSurvey = structuredClone(localSurvey);
  addValidationLanguages(validationSurvey, finalLanguages, localSurvey.workspaceId);
  if (validationSurvey.languages.length > localSurvey.languages.length) {
    addMultiLanguageLabels(validationSurvey, extractLanguageCodes(validationSurvey.languages));
  }
  applyValidationChanges(validationSurvey, translationChanges);
  issues.push(...duplicateLabelsFor(validationSurvey, changedLanguages));

  // A source edit is only applied when the user ticks its checkbox, but it can create a duplicate in
  // the default language just like a translation can. Warn only about duplicates it would introduce,
  // so the message can say that the source update is the cause.
  if (sourceLanguages.size === 0) return;
  const baseline = new Set(duplicateLabelsFor(validationSurvey, sourceLanguages).map(duplicateKey));
  applyValidationChanges(validationSurvey, sourceChanges);
  for (const issue of duplicateLabelsFor(validationSurvey, sourceLanguages)) {
    if (baseline.has(duplicateKey(issue))) continue;
    issues.push({ ...issue, params: { ...issue.params, source: 1 } });
  }
};

/**
 * What the file would change in `localSurvey`: source changes, translation changes, new languages, and
 * every reason a row or column is skipped. Throws `TranslationsPreviewError` when the file is not this
 * survey's (default language changed, or no default at all).
 */
export const buildTranslationsPreview = ({
  localSurvey,
  persistedSurvey,
  read,
  workspaceLanguages,
  canManageWorkspace,
  fallbackDefault,
}: {
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  read: TTranslationsPreviewRead;
  workspaceLanguages: readonly Language[];
  canManageWorkspace: boolean;
  fallbackDefault: string;
}): TTranslationsPreview => {
  const issues: TTranslationsIssue[] = [...read.issues];
  const languages = buildLanguageMappings({
    localSurvey,
    read,
    workspaceLanguages,
    canManageWorkspace,
    issues,
  });
  const index = indexSurveyTextsByLocator(localSurvey);
  for (const locator of index.duplicates) {
    pushIssue(issues, { code: "locator_skipped", locator, params: { reason: "duplicate" } });
  }

  const context: TPreviewBuildContext = {
    localSurvey,
    persistedSurvey,
    read,
    languages,
    issues,
    fallbackDefault,
  };
  const { sourceChanges, translationChanges } = buildChanges(context, index);
  const finalised = finaliseLanguages(languages, translationChanges, issues);
  validateDuplicateLabels(
    localSurvey,
    finalised.finalLanguages,
    translationChanges,
    sourceChanges,
    finalised.issues
  );

  const skipped = finalised.issues.filter(({ severity }) => severity !== "info").length;
  const counts: TTranslationsPreviewCounts = {
    translations: translationChanges.length,
    source: sourceChanges.length,
    languagesAdded: finalised.finalLanguages.filter(({ status }) => status === "add-to-survey").length,
    languagesCreated: finalised.finalLanguages.filter(({ status }) => status === "create-in-workspace")
      .length,
    skipped,
  };

  return {
    languages: finalised.finalLanguages,
    sourceChanges,
    translationChanges,
    issues: finalised.issues,
    counts,
    hasChanges:
      translationChanges.length > 0 ||
      sourceChanges.length > 0 ||
      counts.languagesAdded > 0 ||
      counts.languagesCreated > 0,
  };
};

export interface TTranslationsApplyResult {
  survey: TSurvey;
  applied: { translations: number; source: number; languagesAdded: number };
  issues: TTranslationsIssue[];
}

/**
 * Add the preview's new languages to the clone, creating a missing workspace language through the
 * callback. A failed creation skips that language's changes and reports it.
 */
const addPreviewLanguages = async ({
  survey,
  preview,
  createWorkspaceLanguage,
  issues,
}: {
  survey: TSurvey;
  preview: TTranslationsPreview;
  createWorkspaceLanguage: (code: string) => Promise<Language>;
  issues: TTranslationsIssue[];
}): Promise<{ addedCodes: string[]; failedCodes: Set<string> }> => {
  const addedCodes: string[] = [];
  const failedCodes = new Set<string>();
  for (const language of preview.languages) {
    if (language.status === "add-to-survey" && language.workspaceLanguage) {
      survey.languages.push({ enabled: true, default: false, language: language.workspaceLanguage });
      addedCodes.push(language.workspaceLanguage.code);
      continue;
    }
    if (language.status !== "create-in-workspace") continue;
    try {
      const created = await createWorkspaceLanguage(language.canonicalCode);
      survey.languages.push({ enabled: true, default: false, language: created });
      addedCodes.push(created.code);
    } catch {
      failedCodes.add(language.canonicalCode);
      issues.push({
        code: "language_not_in_workspace",
        severity: "warning",
        language: language.code,
        params: { code: language.canonicalCode, reason: "create_failed" },
      });
    }
  }
  return { addedCodes, failedCodes };
};

const applyChanges = (
  survey: TSurvey,
  changes: TTranslationsPreviewChange[],
  failedCodes: ReadonlySet<string>
): { translations: number; source: number } => {
  const applied = { translations: 0, source: 0 };
  for (const change of changes) {
    if (failedCodes.has(change.textKey)) continue;
    setTranslationAtPathMutable(survey, change.path, change.textKey, change.next, change.defaultValue);
    if (change.isSource) applied.source += 1;
    else applied.translations += 1;
  }
  return applied;
};

/**
 * Apply a reviewed preview to `localSurvey`. New workspace languages are created here, before the survey
 * is touched; a failed creation skips that language's changes and reports it. Nothing is persisted: the
 * caller puts the returned survey into the editor, which saves it later.
 */
export const applyTranslationsPreview = async ({
  localSurvey,
  preview,
  includeSource,
  createWorkspaceLanguage,
}: {
  localSurvey: TSurvey;
  preview: TTranslationsPreview;
  includeSource: boolean;
  createWorkspaceLanguage: (code: string) => Promise<Language>;
}): Promise<TTranslationsApplyResult> => {
  const survey = structuredClone(localSurvey);
  const issues: TTranslationsIssue[] = [...preview.issues];
  const { addedCodes, failedCodes } = await addPreviewLanguages({
    survey,
    preview,
    createWorkspaceLanguage,
    issues,
  });

  if (addedCodes.length > 0) {
    addMultiLanguageLabels(survey, extractLanguageCodes(survey.languages));
  }

  const applied = applyChanges(
    survey,
    [...(includeSource ? preview.sourceChanges : []), ...preview.translationChanges],
    failedCodes
  );

  return { survey, applied: { ...applied, languagesAdded: addedCodes.length }, issues };
};
