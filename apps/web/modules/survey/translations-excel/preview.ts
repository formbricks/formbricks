import type { TFunction } from "i18next";
import type { Language } from "@formbricks/database/prisma-browser";
import type { TUnlockedOptionText } from "@formbricks/types/surveys/published-lock";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { createRecallTokenPattern, extractCompleteRecallIds } from "@/lib/utils/recall";
import { isCutToFitCell, toCellText } from "@/modules/survey/excel-export/cell-text";
import { EXCEL_EXPORT_MAX_CELL_CHARS } from "@/modules/survey/excel-export/limits";
import { type TSurveyText, isOtherOptionPlaceholder } from "@/modules/survey/lib/survey-texts";
import { isTranslationPathLocked } from "@/modules/survey/multi-language-surveys/lib/published-translation-lock";
import { type TCarriedOptions, createCarriedOptions } from "./carried-options";
import { buildLanguageMappings, languageKeyOf } from "./languages";
import { indexSurveyTextsByLocator } from "./locator";
import { validateDuplicateLabels } from "./preview-duplicates";
import {
  collapseDefaultLanguageIssues,
  createRecallNamer,
  droppedRecallIssue,
  keepCleanedIssuesOfChanges,
} from "./preview-issues";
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
  /** The option texts the editor unlocked on a published survey (ADR 0069): an upload may change them too. */
  unlockedOptionTexts: readonly TUnlockedOptionText[];
  /** Names a recalled item as the editor does, once per id for the whole preview. */
  nameRecall: (id: string) => string;
  /** Options carried forward from an earlier question: changed there, and synced to their copies. */
  carried: TCarriedOptions;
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
  const dropped = droppedRecallIssue(change, allowedRecalls, context.nameRecall);
  if (dropped) context.issues.push(dropped);
  return true;
};

/**
 * Why a filled cell cannot be applied: a text cut to fit the sheet, or a cell that cleaning left empty
 * (it held only what the survey cannot keep, such as a script or an image). An empty cell means "leave
 * it alone", so a cleaned-away cell is reported rather than dropped silently.
 */
const skippedCellCode = (
  current: string,
  cell: { raw: string; value?: string },
  truncatedSuffix: string,
  isRichText: boolean
): "cell_truncated" | "cell_emptied" | null => {
  if (isCutToFitCell(current) || isCutCell(cell.raw, truncatedSuffix)) return "cell_truncated";
  const next = cell.value ?? cell.raw;
  // Rich text keeps its wrapper (`<p></p>`) when cleaning removes everything inside it.
  const visible = isRichText ? getTextContent(next) : next.trim();
  if (visible === "") return "cell_emptied";
  return null;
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
  const { read, issues } = context;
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
  const skipped = skippedCellCode(current, cell, read.truncatedSuffix, text.isRichText);
  if (skipped) {
    pushIssue(issues, {
      code: skipped,
      row: row.row,
      locator: row.locator,
      language: mapping.isDefault ? "default" : mapping.code,
    });
    return null;
  }

  const next = cell.value ?? cell.raw;
  if (next === current) return null;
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

  const lock = findPublishedLock(context, text, textKey);
  if (lock) {
    pushIssue(issues, {
      code: "translation_locked",
      row: row.row,
      locator: row.locator,
      language: change.language,
      ...lock,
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

/**
 * Whether the published lock keeps a change from `text` (ADR 0020). Apply syncs an option's change to its
 * carried copies, and the lock holds for each copy too, so the change goes through only when none of them
 * is locked. A locked copy has no row of its own: the note's params name its question, where the user
 * unlocks it.
 */
const findPublishedLock = (
  { localSurvey, persistedSurvey, unlockedOptionTexts, carried }: TPreviewBuildContext,
  text: TSurveyText,
  textKey: string
): Pick<TTranslationsIssue, "params"> | null => {
  const isLocked = (path: string) =>
    isTranslationPathLocked(localSurvey, persistedSurvey, path, textKey, unlockedOptionTexts);
  if (isLocked(text.path)) return {};
  const lockedCopy = carried.copiesOf(text).find(({ path }) => isLocked(path));
  return lockedCopy ? { params: { elementId: lockedCopy.elementId } } : null;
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
        params: { reason: index.duplicates.has(row.locator) ? "duplicate" : "unknown" },
      });
      continue;
    }
    if (context.carried.isCarriedOption(text)) {
      pushIssue(context.issues, {
        code: "locator_skipped",
        row: row.row,
        locator: row.locator,
        params: { reason: "carried" },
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

/**
 * What the file would change in `localSurvey`: source changes, translation changes, new languages, and
 * every reason a row or column is skipped. Throws `TranslationsPreviewError` when the file is not this
 * survey's (default language changed, or no default at all).
 */
export const buildTranslationsPreview = ({
  t,
  localSurvey,
  persistedSurvey,
  read,
  workspaceLanguages,
  canManageWorkspace,
  fallbackDefault,
  includeSource,
  unlockedOptionTexts = [],
}: {
  t: TFunction;
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  read: TTranslationsPreviewRead;
  workspaceLanguages: readonly Language[];
  canManageWorkspace: boolean;
  fallbackDefault: string;
  /**
   * Whether the preview's source edits are approved: a translation's recalls are checked against them, and
   * only approved edits are checked for duplicate option labels.
   */
  includeSource: boolean;
  /** The option texts the editor unlocked on a published survey (ADR 0069). */
  unlockedOptionTexts?: readonly TUnlockedOptionText[];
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
    unlockedOptionTexts,
    nameRecall: createRecallNamer(localSurvey, t),
    carried: createCarriedOptions(localSurvey),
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
  // Source edits are checked only once the user ticks them: until then Apply leaves the source text alone.
  validateDuplicateLabels(
    localSurvey,
    finalised.finalLanguages,
    translationChanges,
    includeSource ? sourceChanges : [],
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
    // Source edits are applied only when approved: until then their cleaning notes describe nothing Apply does.
    issues: keepCleanedIssuesOfChanges(finalised.issues, [
      ...(includeSource ? sourceChanges : []),
      ...translationChanges,
    ]),
    counts,
    hasChanges:
      translationChanges.length > 0 ||
      sourceChanges.length > 0 ||
      counts.languagesAdded > 0 ||
      counts.languagesCreated > 0,
  };
};
