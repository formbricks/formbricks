import type { Language } from "@formbricks/database/prisma-browser";
import type { TSurveyText } from "@/modules/survey/lib/survey-texts";

/**
 * The translations workbook's read model (ENG-4009). The reader returns what the file says, cell by cell;
 * matching it to a survey, checking source text and the published lock, and applying it happen on the
 * client against the editor's `localSurvey`.
 */

export type TTranslationsIssueSeverity = "info" | "warning";

export type TTranslationsIssueCode =
  | "language_skipped"
  | "locator_skipped"
  | "info_mismatch"
  | "format_unsupported"
  | "formatting_stripped"
  | "script_stripped"
  | "link_stripped"
  | "markup_escaped"
  | "duplicate_labels"
  | "cell_truncated"
  | "cell_emptied"
  | "cell_too_long"
  | "source_text_changed"
  | "default_language_changed"
  | "translation_locked"
  | "recall_tokens_changed"
  | "recall_dropped"
  | "language_added_to_survey"
  | "language_added_to_workspace"
  | "language_not_in_workspace"
  | "language_not_applied"
  | "language_empty"
  | "removed_language";

export interface TTranslationsIssue {
  code: TTranslationsIssueCode;
  severity: TTranslationsIssueSeverity;
  /** The 1-based sheet row, when the issue is about one row. */
  row?: number;
  /** The locator the row names, when it is known. */
  locator?: string;
  /** The language code the issue is about, when it is about one language. */
  language?: string;
  /** Machine-readable details; the UI owns the wording. */
  params?: Record<string, string | number>;
}

/** One language column the file names, in the sheet's order. */
export interface TTranslationsLanguageColumn {
  /** The code exactly as the header writes it; this is what the survey's language codes are matched against. */
  code: string;
  /** The canonical form, used to compare duplicates and to create a workspace language. */
  canonicalCode: string;
  /** The visible header as the file holds it. */
  header: string;
  /** The zero-based column in the sheet's used range. */
  column: number;
  isDefault: boolean;
}

/** One row below the header, with its cells by canonical language code. */
export interface TTranslationsRow {
  /** The 1-based sheet row, as the user sees it. */
  row: number;
  locator: string;
  /** Each found language's cell, by code. An empty cell is `""`. */
  cells: Map<string, string>;
}

/** The visible Info sheet, when the file still has one. */
export interface TTranslationsInfo {
  format: number | null;
  kind: string;
  surveyId: string;
  defaultCode: string;
  languages: string[];
  downloadedAt: string;
  locale: string;
}

export interface TTranslationsRead {
  languages: TTranslationsLanguageColumn[];
  rows: TTranslationsRow[];
  info: TTranslationsInfo | null;
  issues: TTranslationsIssue[];
}

export type TTranslationsFileReason =
  | "not_translations"
  | "survey_export"
  | "missing_locator"
  | "missing_sheet"
  | "missing_default"
  | "duplicate_default"
  | "no_language_columns"
  | "duplicate_locator"
  | "duplicate_language"
  | "no_data"
  | "too_large"
  | "unreadable";

/** A workbook the translations route refuses before any cell reaches the client. */
export class TranslationsFileError extends Error {
  constructor(
    readonly reason: TTranslationsFileReason,
    message: string,
    /**
     * Whether the workbook carries a positive translations marker. `false` only when a sheet is merely
     * *called* `Translations`: another tool's tab of that name must not block its own document import.
     */
    readonly recognized = true
  ) {
    super(message);
    this.name = "TranslationsFileError";
  }
}

/** One sanitized cell as the preview route returns it: the raw text, plus the stored value when sanitizing changed it. */
export interface TTranslationsSanitizedCell {
  raw: string;
  value?: string;
}

export interface TTranslationsSanitizedRow {
  row: number;
  locator: string;
  cells: Record<string, TTranslationsSanitizedCell>;
}

/** The JSON shape of a parsed translations workbook, after server-side sanitization. */
export interface TTranslationsPreviewRead {
  languages: TTranslationsLanguageColumn[];
  rows: TTranslationsSanitizedRow[];
  info: TTranslationsInfo | null;
  issues: TTranslationsIssue[];
  /** What the exporting file appends to a cell cut at Excel's limit, in the file's own locale. */
  truncatedSuffix: string;
  /** The editor's "please specify" fallback in the exporting file's locale: what an unset Other cell holds. */
  fallbackDefault: string;
}

/** The client-side preview model: what the file would change in the editor's `localSurvey`. */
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
  /** What holds the text and which of its fields it is, so the preview can name it as the editor does. */
  text: Pick<TSurveyText, "owner" | "field">;
  /** The file's column the cell came from, as its header writes the code. */
  column: string;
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
    readonly reason: "no_default_language" | "no_matching_rows",
    message: string
  ) {
    super(message);
    this.name = "TranslationsPreviewError";
  }
}
