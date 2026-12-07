/**
 * The translations workbook's read model (ENG-4009). The reader returns what the file says, cell by cell;
 * matching it to a survey, checking source text and the published lock, and applying it happen on the
 * client against the editor's `localSurvey`.
 */

export type TTranslationsIssueSeverity = "info" | "warning" | "error";

export type TTranslationsIssueCode =
  | "language_skipped"
  | "locator_skipped"
  | "info_mismatch"
  | "formatting_stripped"
  | "script_stripped"
  | "link_stripped"
  | "markup_escaped"
  | "duplicate_labels"
  | "cell_truncated"
  | "source_text_changed"
  | "translation_locked"
  | "recall_tokens_changed"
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
  | "duplicate_language"
  | "unsupported_version"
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

/** What the client computes for one cell before the preview applies it. */
export interface TTranslationsCellChange {
  locator: string;
  row: number;
  language: string;
  current: string;
  next: string;
  isSource: boolean;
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
}
