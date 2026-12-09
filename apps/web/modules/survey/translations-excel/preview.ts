import type { Language } from "@formbricks/database/prisma-browser";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { findLanguageCodesForDuplicateLabels } from "@formbricks/types/surveys/validation";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { createRecallTokenPattern, extractCompleteRecallIds, getRecallItemLabel } from "@/lib/utils/recall";
import { isCutToFitCell, toCellText } from "@/modules/survey/excel-export/cell-text";
import { EXCEL_EXPORT_MAX_CELL_CHARS } from "@/modules/survey/excel-export/limits";
import { type TSurveyText, isOtherOptionPlaceholder } from "@/modules/survey/lib/survey-texts";
import { isTranslationPathLocked } from "@/modules/survey/multi-language-surveys/lib/published-translation-lock";
import { setTranslationAtPathMutable } from "@/modules/survey/multi-language-surveys/lib/utils";
import { buildLanguageMappings, languageKeyOf } from "./languages";
import { indexSurveyTextsByLocator } from "./locator";
import {
  type TTranslationsIssue,
  type TTranslationsPreview,
  type TTranslationsPreviewChange,
  type TTranslationsPreviewCounts,
  type TTranslationsPreviewLanguage,
  type TTranslationsPreviewRead,
  TranslationsPreviewError,
} from "./types";

export { TranslationsPreviewError };
export type {
  TTranslationsLanguageStatus,
  TTranslationsPreview,
  TTranslationsPreviewChange,
  TTranslationsPreviewCounts,
  TTranslationsPreviewLanguage,
} from "./types";

/**
 * Building a translations preview from the editor's `localSurvey` (ENG-4009).
 *
 * The server has already parsed and sanitized the cells. This module only decides what changes: an empty
 * cell leaves the current text alone; a changed cell becomes a change; a source (default-language) cell is
 * a change only when the preview's source checkbox is on; a published option text is skipped; a language
 * column that is new is added to the survey, and, when the workspace lacks it, created at Apply. Writing
 * the approved changes into the survey lives in `apply.ts`.
 */

const recallIssue = (text: string, allowed: ReadonlySet<string>): boolean => {
  if (!text.includes("#recall:")) return false;
  const ids = extractCompleteRecallIds(text);
  // A `#recall:` left outside a complete token is a half-typed or half-deleted recall: the renderer
  // would show it literally, so it is a change like any other.
  if (text.replace(createRecallTokenPattern(), "").includes("#recall:")) return true;
  return ids.some((id) => !allowed.has(id));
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
  /** Whether the file's default column names the survey's current default language. */
  defaultMatches: boolean;
  /** What a text with no stored default (the Other placeholder) gets when a translation creates it. */
  fallbackDefault: string;
  /** The fallback in the file's locale: what the export wrote into an unset Other placeholder's cell. */
  fileFallback: string;
};

const pushIssue = (
  issues: TTranslationsIssue[],
  issue: Omit<TTranslationsIssue, "severity"> & { severity?: TTranslationsIssue["severity"] }
): void => {
  issues.push({ severity: "warning", ...issue });
};

/**
 * Whether a default cell is the export's echo of the editor's fallback rather than a stored source text:
 * an "Other" placeholder the survey never stored (or stored empty), which the export writes with the
 * editor's fallback so a translator sees the words. Coming back untouched it is not a source edit; a
 * real replacement differs from the fallback and is offered as one.
 */
const isEchoedSource = (text: TSurveyText, cell: { raw: string }, fallbackDefault: string): boolean =>
  isOtherOptionPlaceholder(text) && !text.value?.default?.trim() && cell.raw === fallbackDefault.trim();

/**
 * Whether a Locator names its text by an id. The welcome card is the one holder with no id, so its Locator
 * is the same in every survey and a match on it says nothing about which survey the file belongs to.
 */
const isIdentityLocator = (locator: string): boolean => locator.includes("[");

/**
 * Whether a cell is one the export cut at Excel's limit. `isCutToFitCell` reads a *text*: once the survey's
 * text was shortened, the cell still holds the cut words and its marker, and writing it back would replace
 * the complete text with a fragment. The marker only appears on cells the export cut, and a cut cell is the
 * cell limit long.
 */
const isCutCell = (cell: string, truncatedSuffix: string): boolean =>
  truncatedSuffix !== "" && cell.length >= EXCEL_EXPORT_MAX_CELL_CHARS - 1 && cell.endsWith(truncatedSuffix);

/**
 * Recalling less than the source is allowed, but deleting a token is the easy mistake in a spreadsheet and
 * quietly turns the personalization off in that language: name the recalls a translation drops.
 */
const droppedRecallIssue = (
  change: TTranslationsPreviewChange,
  sourceRecalls: ReadonlySet<string>,
  survey: TSurvey
): TTranslationsIssue | null => {
  const kept = new Set(extractCompleteRecallIds(change.next));
  const dropped = [...sourceRecalls].filter((id) => !kept.has(id));
  if (dropped.length === 0) return null;
  return {
    code: "recall_dropped",
    severity: "info",
    row: change.row,
    locator: change.locator,
    language: change.language,
    params: {
      recalls: dropped.map((id) => `@${getRecallItemLabel(id, survey, "default") ?? id}`).join(", "),
    },
  };
};

/**
 * Whether a translation's recalls let it apply. A translation may only recall what the source it will be read
 * next to recalls: the approved source edit when there is one, the stored source otherwise. Dropping a recall
 * is allowed and noted.
 */
const checkTranslationRecalls = (
  change: TTranslationsPreviewChange,
  text: TSurveyText,
  context: TPreviewBuildContext,
  sourceNext: string | undefined
): boolean => {
  const allowedRecalls = new Set(
    extractCompleteRecallIds(sourceNext ?? text.value?.default ?? change.defaultValue)
  );
  if (recallIssue(change.next, allowedRecalls)) {
    pushIssue(context.issues, {
      code: "recall_tokens_changed",
      row: change.row,
      locator: change.locator,
      language: change.language,
    });
    return false;
  }
  const dropped = droppedRecallIssue(change, allowedRecalls, context.localSurvey);
  if (dropped) context.issues.push(dropped);
  return true;
};

/** One cell as a change, or `null` when it changes nothing. Pushes the reason when it is skipped. */
const buildCellChange = ({
  row,
  mapping,
  text,
  context,
  sourceNext,
}: {
  row: TTranslationsPreviewRead["rows"][number];
  mapping: TTranslationsPreviewLanguage;
  text: TSurveyText;
  context: TPreviewBuildContext;
  /** The source text Apply will write for this row, when the user approved its source edit. */
  sourceNext?: string;
}): { change: TTranslationsPreviewChange; isSource: boolean } | null => {
  const { read, localSurvey, persistedSurvey, issues } = context;
  const textKey = languageKeyOf(mapping);
  if (!textKey || mapping.status === "blocked" || mapping.status === "empty") return null;
  // The file's default column is its source reference; when the survey's default changed, its cells are
  // not the survey's source text, so source edits are not applied (the warning says so).
  if (mapping.isDefault && !context.defaultMatches) return null;

  const cell = row.cells[mapping.code];
  if (!cell || cell.raw === "") return null;
  const current = text.value?.[textKey] ?? "";
  // The sheet reader trims each cell; compare against the same transform, trimmed, so an untouched text
  // with surrounding whitespace is not reported as an edit.
  if (cell.raw === toCellText(current, read.truncatedSuffix).trim()) return null;
  // The "Other" placeholder's default is the editor's fallback, not a stored source text; the file
  // carries it so the translator sees the words, but it must not become a source edit.
  if (mapping.isDefault && isEchoedSource(text, cell, context.fileFallback)) return null;
  if (isCutToFitCell(current) || isCutCell(cell.raw, read.truncatedSuffix)) {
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
    text: { owner: text.owner, field: text.field },
    column: mapping.code,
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

  return checkTranslationRecalls(change, text, context, sourceNext) ? { change, isSource: false } : null;
};

type TRowChanges = {
  sourceChanges: TTranslationsPreviewChange[];
  translationChanges: TTranslationsPreviewChange[];
};

/** One row's cells as changes: the source cell first, then translations checked against the source it writes. */
const buildRowChanges = ({
  row,
  text,
  context,
  defaultMapping,
  includeSource,
}: {
  row: TTranslationsPreviewRead["rows"][number];
  text: TSurveyText;
  context: TPreviewBuildContext;
  defaultMapping: TTranslationsPreviewLanguage | undefined;
  includeSource: boolean;
}): TRowChanges => {
  const changes: TRowChanges = { sourceChanges: [], translationChanges: [] };
  const source = defaultMapping ? buildCellChange({ row, mapping: defaultMapping, text, context }) : null;
  if (source) changes.sourceChanges.push(source.change);
  const sourceNext = includeSource ? source?.change.next : undefined;
  for (const mapping of context.languages) {
    if (mapping.isDefault) continue;
    const result = buildCellChange({ row, mapping, text, context, sourceNext });
    if (result) changes.translationChanges.push(result.change);
  }
  return changes;
};

const buildChanges = (
  context: TPreviewBuildContext,
  index: ReturnType<typeof indexSurveyTextsByLocator>,
  includeSource: boolean
): TRowChanges => {
  const changes: TRowChanges = { sourceChanges: [], translationChanges: [] };
  const defaultMapping = context.languages.find(({ isDefault }) => isDefault);
  for (const row of context.read.rows) {
    const text = index.byLocator.get(row.locator);
    if (!text) {
      pushIssue(context.issues, {
        code: "locator_skipped",
        row: row.row,
        locator: row.locator,
        params: { reason: index.duplicates.includes(row.locator) ? "duplicate" : "unknown" },
      });
      continue;
    }
    const rowChanges = buildRowChanges({ row, text, context, defaultMapping, includeSource });
    changes.sourceChanges.push(...rowChanges.sourceChanges);
    changes.translationChanges.push(...rowChanges.translationChanges);
  }
  return changes;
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

/** Issues about how a cell was cleaned before it was applied: they only matter for a cell that is applied. */
const CLEANED_CELL_CODES = new Set<TTranslationsIssue["code"]>([
  "formatting_stripped",
  "script_stripped",
  "link_stripped",
  "markup_escaped",
]);

/**
 * Drop the cleaning notes of cells that change nothing (unchanged, skipped, or empty): the preview lists them
 * under the cells it applies, so a note without its change would read as if something had been applied.
 */
const keepCleanedIssuesOfChanges = (
  issues: TTranslationsIssue[],
  changes: readonly TTranslationsPreviewChange[]
): TTranslationsIssue[] => {
  const changed = new Set(changes.map(({ row, column }) => `${row}\u0000${column}`));
  return issues.filter(
    (issue) =>
      !CLEANED_CELL_CODES.has(issue.code) ||
      issue.row === undefined ||
      changed.has(`${issue.row}\u0000${issue.language ?? ""}`)
  );
};

/**
 * When the survey's default language changed since the download, the file's Info sheet, its default column
 * and the column of the new default all disagree with the survey. One message says so; the three it would
 * otherwise show name file internals.
 */
const collapseDefaultLanguageIssues = (issues: TTranslationsIssue[]): TTranslationsIssue[] =>
  issues.filter(
    (issue) =>
      !(issue.code === "info_mismatch" && issue.params?.field === "default") &&
      !(issue.code === "language_skipped" && issue.params?.reason === "survey_default")
  );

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
  includeSource,
}: {
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  read: TTranslationsPreviewRead;
  workspaceLanguages: readonly Language[];
  canManageWorkspace: boolean;
  fallbackDefault: string;
  /** Whether the preview's source edits are approved: a translation's recalls are checked against them. */
  includeSource: boolean;
}): TTranslationsPreview => {
  const issues: TTranslationsIssue[] = [...read.issues];
  const { languages, defaultMatches } = buildLanguageMappings({
    localSurvey,
    read,
    workspaceLanguages,
    canManageWorkspace,
    issues,
  });
  const index = indexSurveyTextsByLocator(localSurvey);

  const context: TPreviewBuildContext = {
    localSurvey,
    persistedSurvey,
    read,
    languages,
    issues,
    defaultMatches,
    fallbackDefault,
    fileFallback: read.fallbackDefault,
  };
  const { sourceChanges, translationChanges } = buildChanges(context, index, includeSource);
  // A workbook from another survey shares the welcome card, whose Locator has no id to tell surveys apart,
  // so a match there proves nothing. Without the optional Info sheet, a row that names a text by an id is
  // the only identity a file carries: refuse a file with no such match instead of previewing another
  // survey's welcome text.
  if (!read.rows.some((row) => isIdentityLocator(row.locator) && index.byLocator.has(row.locator))) {
    throw new TranslationsPreviewError(
      "no_matching_rows",
      "No row names a text of this survey; download the translations file for this survey and try again"
    );
  }
  const finalised = finaliseLanguages(
    languages,
    translationChanges,
    defaultMatches ? issues : collapseDefaultLanguageIssues(issues)
  );
  validateDuplicateLabels(
    localSurvey,
    finalised.finalLanguages,
    translationChanges,
    sourceChanges,
    finalised.issues
  );

  const counts: TTranslationsPreviewCounts = {
    translations: translationChanges.length,
    source: sourceChanges.length,
    languagesAdded: finalised.finalLanguages.filter(({ status }) => status === "add-to-survey").length,
    languagesCreated: finalised.finalLanguages.filter(({ status }) => status === "create-in-workspace")
      .length,
  };

  return {
    languages: finalised.finalLanguages,
    sourceChanges,
    translationChanges,
    issues: keepCleanedIssuesOfChanges(finalised.issues, [...sourceChanges, ...translationChanges]),
    counts,
    hasChanges:
      translationChanges.length > 0 ||
      sourceChanges.length > 0 ||
      counts.languagesAdded > 0 ||
      counts.languagesCreated > 0,
  };
};
