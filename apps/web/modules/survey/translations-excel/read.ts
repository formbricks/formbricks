import type * as XLSX from "xlsx";
import { normalizeImportLanguageCode } from "@/modules/survey/import/core/language-codes";
import { EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS } from "../excel-export/limits";
import { TRANSLATIONS_DEFAULT_MARKER, clipEcho, hasDefaultMarker, parseLanguageHeader } from "./format";
import { canonicalLocator } from "./locator";
import {
  type TParsedSheet,
  cellAt,
  findTranslationsSheet,
  isLocatorHeader,
  parseSheets,
  readInfo,
} from "./read-sheets";
import {
  type TTranslationsFileReason,
  type TTranslationsInfo,
  type TTranslationsIssue,
  type TTranslationsLanguageColumn,
  type TTranslationsRead,
  type TTranslationsRow,
  TranslationsFileError,
} from "./types";

/**
 * Reading the translations workbook (ENG-4009). This runs in the upload's worker, on a workbook parsed
 * through the same zip guard and XML limits as the survey import; it only turns the sheets into rows.
 * Sanitization, matching and the published-lock checks happen after this, on the server and the client.
 *
 * `./read-sheets` finds the sheet by its `Locator` header among the sheets the upload worker parses — the
 * first and the ones named there — so a sheet renamed or moved on its own still reads. A sheet that is
 * both renamed and moved is reported as missing. The `Info` sheet is optional and only validates; the
 * visible headers are the source of truth.
 */

const normalizeCode = (code: string): string | null => {
  if (code.trim().toLowerCase() === "default") return "default";
  return normalizeImportLanguageCode(code);
};

type TLanguageRead = {
  languages: TTranslationsLanguageColumn[];
  defaultCode: string;
  issues: TTranslationsIssue[];
};

type TDefaultColumnState = { current: TTranslationsLanguageColumn | null };

const readLanguageColumn = ({
  text,
  column,
  seen,
  defaultState,
  issues,
}: {
  text: string;
  column: number;
  seen: Set<string>;
  defaultState: TDefaultColumnState;
  issues: TTranslationsIssue[];
}): TTranslationsLanguageColumn | null => {
  const parsed = parseLanguageHeader(text);
  if (!parsed) {
    issues.push({
      code: "language_skipped",
      severity: "warning",
      params: { header: clipEcho(text), reason: "unknown_code" },
    });
    return null;
  }

  const code = normalizeCode(parsed.code);
  if (!code) {
    if (parsed.isDefault || hasDefaultMarker(text)) {
      throw new TranslationsFileError(
        "missing_default",
        `The default language header "${text}" has no language code Formbricks knows`
      );
    }
    issues.push({
      code: "language_skipped",
      severity: "warning",
      params: { header: clipEcho(text), code: clipEcho(parsed.code), reason: "unknown_code" },
    });
    return null;
  }

  if (seen.has(code)) {
    throw new TranslationsFileError(
      "duplicate_language",
      `The file has more than one column for the language ${parsed.code}`
    );
  }
  seen.add(code);

  if (parsed.isDefault && defaultState.current) {
    throw new TranslationsFileError(
      "duplicate_default",
      "The file marks more than one language column as the default"
    );
  }

  const language: TTranslationsLanguageColumn = {
    code: parsed.code.trim(),
    canonicalCode: code,
    header: text,
    column,
    isDefault: parsed.isDefault,
  };
  if (parsed.isDefault) defaultState.current = language;
  return language;
};

const readLanguageColumns = (header: string[], locatorColumn: number): TLanguageRead => {
  const languages: TTranslationsLanguageColumn[] = [];
  const issues: TTranslationsIssue[] = [];
  const seen = new Set<string>();
  const defaultState: TDefaultColumnState = { current: null };

  for (const [column, raw] of header.entries()) {
    if (column === locatorColumn) continue;
    const text = raw.trim();
    if (!text) continue;
    if (isLocatorHeader(text)) {
      throw new TranslationsFileError("duplicate_locator", "The file has more than one Locator column");
    }
    const language = readLanguageColumn({ text, column, seen, defaultState, issues });
    if (language) languages.push(language);
  }

  if (!defaultState.current) {
    throw new TranslationsFileError(
      "missing_default",
      `The file has no default-language column; mark one language header with "${TRANSLATIONS_DEFAULT_MARKER}"`
    );
  }
  if (languages.length < 2) {
    throw new TranslationsFileError(
      "no_language_columns",
      "The file has no language column besides the default one"
    );
  }
  return { languages, defaultCode: defaultState.current.code, issues };
};

type TRowRead = { row: TTranslationsRow | null; chars: number };

const tooLargeError = (): TranslationsFileError =>
  new TranslationsFileError(
    "too_large",
    `The sheet's cells must not hold more than ${EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS} characters together`
  );

const readRow = ({
  sheet,
  index,
  languages,
  locatorColumn,
  seen,
  issues,
  chars,
}: {
  sheet: TParsedSheet;
  index: number;
  languages: TTranslationsLanguageColumn[];
  locatorColumn: number;
  seen: Set<string>;
  issues: TTranslationsIssue[];
  chars: number;
}): TRowRead => {
  const row = sheet.rows[index] ?? [];
  if (!row.some((cell) => cell.trim() !== "")) return { row: null, chars };

  const sheetRow = sheet.origin.row + index + 1;
  const rawLocator = cellAt(sheet.rows, index, locatorColumn).trim();
  if (!rawLocator) {
    issues.push({
      code: "locator_skipped",
      severity: "warning",
      row: sheetRow,
      params: { reason: "missing" },
    });
    return { row: null, chars };
  }

  // The Locator column is read as well as the language cells: a cell can hold 32,767 characters, and an
  // echo of it into every warning would otherwise be a response many times the file's size.
  chars += rawLocator.length;
  if (chars > EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS) throw tooLargeError();

  const locator = canonicalLocator(rawLocator);
  if (!locator) {
    issues.push({
      code: "locator_skipped",
      severity: "warning",
      row: sheetRow,
      locator: clipEcho(rawLocator),
      params: { reason: "invalid" },
    });
    return { row: null, chars };
  }

  const cells = new Map<string, string>();
  for (const { code, column } of languages) {
    const cell = cellAt(sheet.rows, index, column).trim();
    chars += cell.length;
    if (chars > EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS) throw tooLargeError();
    cells.set(code, cell);
  }
  // An empty row is ignored before the locator is claimed, so a blank row repeated before a filled one
  // does not shadow the filled one.
  if ([...cells.values()].every((cell) => cell === "")) return { row: null, chars };

  if (seen.has(locator)) {
    issues.push({
      code: "locator_skipped",
      severity: "warning",
      row: sheetRow,
      locator: clipEcho(locator),
      params: { reason: "duplicate" },
    });
    return { row: null, chars };
  }
  seen.add(locator);
  return { row: { row: sheetRow, locator, cells }, chars };
};

const readRows = (
  sheet: TParsedSheet,
  languages: TTranslationsLanguageColumn[],
  locatorColumn: number,
  issues: TTranslationsIssue[]
): TTranslationsRow[] => {
  const rows: TTranslationsRow[] = [];
  const seen = new Set<string>();
  // The headers count against the same budget: they can be long, and warnings echo them.
  let chars = (sheet.rows[sheet.headerIndex] ?? []).reduce((sum, cell) => sum + cell.trim().length, 0);
  if (chars > EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS) throw tooLargeError();
  for (let index = sheet.headerIndex + 1; index < sheet.rows.length; index += 1) {
    const read = readRow({ sheet, index, languages, locatorColumn, seen, issues, chars });
    chars = read.chars;
    if (read.row) rows.push(read.row);
  }
  return rows;
};

const requireLocatorColumn = (header: string[], named: boolean, fromInfo: boolean): number => {
  const locatorColumn = header.findIndex(isLocatorHeader);
  if (locatorColumn >= 0) return locatorColumn;
  throw new TranslationsFileError(
    named || fromInfo ? "missing_locator" : "not_translations",
    "The translations sheet has no Locator column"
  );
};

const compareInfoWithHeaders = (
  info: TTranslationsInfo,
  languageRead: TLanguageRead,
  issues: TTranslationsIssue[]
): void => {
  const defaultColumn = languageRead.languages.find(({ isDefault }) => isDefault);
  if (info.defaultCode) {
    const infoDefault = normalizeCode(info.defaultCode);
    if (infoDefault && defaultColumn && infoDefault !== defaultColumn.canonicalCode) {
      issues.push({
        code: "info_mismatch",
        severity: "warning",
        params: { field: "default", file: clipEcho(defaultColumn.code), info: clipEcho(info.defaultCode) },
      });
    }
  }
  if (info.languages.length === 0) return;

  const headerCodes = new Set(languageRead.languages.map(({ canonicalCode }) => canonicalCode));
  const infoCodes = [...new Set(info.languages.map((code) => normalizeCode(code) ?? code))].sort((a, b) =>
    a.localeCompare(b)
  );
  // A column the translator added is expected, not a disagreement: warn only about a language the Info
  // sheet names whose column is gone, which is the one direction the visible headers cannot show.
  const missingColumns = infoCodes.filter((code) => !headerCodes.has(code));
  if (missingColumns.length > 0) {
    issues.push({
      code: "info_mismatch",
      severity: "warning",
      params: {
        field: "languages",
        file: clipEcho([...headerCodes].join(", ")),
        info: clipEcho(missingColumns.join(", ")),
      },
    });
  }
};

/**
 * A parsed workbook as the translations file. Throws `TranslationsFileError` for a workbook that is not
 * this file, a missing/duplicated default, a duplicate language, or no data.
 */
export const translationsFromBook = (book: XLSX.WorkBook): TTranslationsRead => {
  const sheets = parseSheets(book);
  const { info, issues: infoIssues } = readInfo(book);
  const { sheet, named, fromInfo } = findTranslationsSheet(book, sheets, info);
  const header = sheet.rows[sheet.headerIndex] ?? [];
  const locatorColumn = requireLocatorColumn(header, named, fromInfo);
  const languageRead = readLanguageColumns(header, locatorColumn);
  const issues = [...infoIssues, ...languageRead.issues];

  if (info) compareInfoWithHeaders(info, languageRead, issues);

  const rows = readRows(sheet, languageRead.languages, locatorColumn, issues);
  if (rows.length === 0) {
    throw new TranslationsFileError("no_data", "The translations sheet has no translation rows");
  }

  return {
    languages: languageRead.languages,
    rows,
    info,
    issues,
  };
};

/**
 * The worker-safe reading of a parsed workbook: a discriminated result rather than a thrown class, so it
 * survives the message port to the route thread. `SurveyImportInputError` from the sheet/zip limits is
 * left to throw and becomes the import's refusal on the thread that picks the file up.
 */
export type TTranslationsBookResult =
  | { status: "read"; read: TTranslationsRead }
  | { status: "not_translations"; reason: "not_translations" | "survey_export" }
  | {
      status: "invalid";
      reason: Exclude<TTranslationsFileReason, "not_translations" | "survey_export">;
      /** Whether the workbook carries a positive translations marker; see `TranslationsFileError`. */
      recognized: boolean;
    };

export const readTranslationsBook = (book: XLSX.WorkBook): TTranslationsBookResult => {
  try {
    return { status: "read", read: translationsFromBook(book) };
  } catch (error) {
    if (error instanceof TranslationsFileError) {
      if (error.reason === "not_translations" || error.reason === "survey_export") {
        return { status: "not_translations", reason: error.reason };
      }
      return { status: "invalid", reason: error.reason, recognized: error.recognized };
    }
    throw error;
  }
};
