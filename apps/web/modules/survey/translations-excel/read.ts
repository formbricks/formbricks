import type * as XLSX from "xlsx";
import { normalizeImportLanguageCode } from "@/modules/survey/import/core/language-codes";
import { readSheetText } from "@/modules/survey/import/document/read-sheet";
import { EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS } from "../excel-export/limits";
import {
  TRANSLATIONS_DEFAULT_MARKER,
  TRANSLATIONS_FORMAT,
  TRANSLATIONS_INFO_KIND_LABEL,
  TRANSLATIONS_INFO_SHEET,
  TRANSLATIONS_KIND,
  TRANSLATIONS_LOCATOR_HEADER,
  TRANSLATIONS_MAX_ROWS,
  TRANSLATIONS_SHEET,
  clipEcho,
  hasDefaultMarker,
  parseLanguageHeader,
} from "./format";
import { canonicalLocator } from "./locator";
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
 * The sheet is found by its `Locator` header among the sheets the upload worker parses — the first and
 * the ones named here — so a sheet renamed or moved on its own still reads. A sheet that is both renamed
 * and moved is reported as missing. The `Info` sheet is optional and only validates; the visible headers
 * are the source of truth.
 */

type TParsedSheet = {
  name: string;
  origin: { row: number; column: number };
  rows: string[][];
  headerIndex: number;
};

const cellAt = (rows: string[][], row: number, column: number): string => rows[row]?.[column] ?? "";

const isLocatorHeader = (cell: string): boolean =>
  cell.trim().toLowerCase() === TRANSLATIONS_LOCATOR_HEADER.toLowerCase();

const parseSheets = (book: XLSX.WorkBook): TParsedSheet[] =>
  book.SheetNames.flatMap((name) => {
    // The Info sheet is validation only, and `readInfo` ignores one past the reader's limits; reading it
    // here too would let such a sheet abort the whole preview through `readSheetText`.
    if (name.toLowerCase() === TRANSLATIONS_INFO_SHEET.toLowerCase()) return [];
    const sheet = book.Sheets[name];
    if (!sheet) return [];
    const { origin, rows } = readSheetText(sheet, { maxRows: TRANSLATIONS_MAX_ROWS });
    // The header is the row that names both columns; a title or note row that happens to say "Locator"
    // alone is skipped. A sheet that only has the Locator header still reads, so a deleted default marker
    // gets its own error.
    const marked = rows.findIndex(
      (row) => row.some(isLocatorHeader) && row.some((cell) => hasDefaultMarker(cell))
    );
    const headerIndex = marked >= 0 ? marked : rows.findIndex((row) => row.some(isLocatorHeader));
    if (headerIndex < 0) return [];
    return [{ name, origin, rows, headerIndex }];
  });

/** Whether a workbook with no Locator is the survey Excel export, whose `key` column names texts by id. */
const looksLikeSurveyExport = (book: XLSX.WorkBook): boolean => {
  if (book.SheetNames.some((name) => name.toLowerCase() === "formbricks")) return true;
  const first = book.SheetNames[0];
  const sheet = first === undefined ? undefined : book.Sheets[first];
  if (!sheet) return false;
  const { rows } = readSheetText(sheet);
  const header = rows.find((row) => row.some((cell) => cell.trim() === "key")) ?? [];
  return header.some((cell) => cell.trim().toLowerCase() === "question id");
};

const toIsoInstantOrEmpty = (text: string): string => {
  const time = Date.parse(text);
  return Number.isNaN(time) ? "" : new Date(time).toISOString();
};

type TInfoRead = {
  info: TTranslationsInfo | null;
  issues: TTranslationsIssue[];
};

const noInfo: TInfoRead = { info: null, issues: [] };

/**
 * The visible `Info` sheet, when the file still has one. It never refuses here: an unrelated workbook
 * may carry a sheet called `Info` whose `format` row means something else, so the caller decides whether
 * the workbook is a translations file at all. A sheet past the reader's limits is ignored, like a
 * missing one: the visible headers are what the file is.
 */
const readInfo = (book: XLSX.WorkBook): TInfoRead => {
  const name = book.SheetNames.find(
    (candidate) => candidate.toLowerCase() === TRANSLATIONS_INFO_SHEET.toLowerCase()
  );
  const sheet = name === undefined ? undefined : book.Sheets[name];
  if (!sheet) return noInfo;

  let rows: string[][];
  try {
    ({ rows } = readSheetText(sheet));
  } catch {
    return noInfo;
  }

  const values = new Map<string, string[]>();
  for (const row of rows) {
    const label = row[0]?.trim();
    if (!label || values.has(label)) continue;
    values.set(
      label,
      row
        .slice(1)
        .map((cell) => cell.trim())
        .filter((cell) => cell !== "")
    );
  }

  const first = (label: string): string => values.get(label)?.[0] ?? "";
  const kind = first(TRANSLATIONS_INFO_KIND_LABEL);
  const issues: TTranslationsIssue[] = [];
  // The Info sheet is validation only; the visible Locator and language headers are the file. A wrong
  // kind is worth a warning, not a refusal, or a one-cell edit would hide a valid translations workbook.
  if (kind && kind !== TRANSLATIONS_KIND) {
    issues.push({
      code: "info_mismatch",
      severity: "warning",
      params: { field: "kind", info: clipEcho(kind) },
    });
  }

  const formatText = first("format");
  const format = formatText === "" ? null : Number.parseInt(formatText, 10);
  if (format !== null && (!Number.isFinite(format) || format < 1 || format > TRANSLATIONS_FORMAT)) {
    // The visible headers are the contract; a format this Formbricks does not know is a warning, not a
    // refusal, so a newer file still reads when its columns are the same.
    issues.push({
      code: "format_unsupported",
      severity: "warning",
      params: { format: clipEcho(formatText) },
    });
  }

  return {
    info: {
      format,
      kind: kind || "",
      surveyId: first("surveyId"),
      defaultCode: first("default"),
      languages: values.get("languages") ?? [],
      downloadedAt: toIsoInstantOrEmpty(first("downloadedAt")),
      locale: first("locale"),
    },
    issues,
  };
};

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

const notTranslationsError = (book: XLSX.WorkBook, detail: string): TranslationsFileError => {
  const surveyExport = looksLikeSurveyExport(book);
  return new TranslationsFileError(
    surveyExport ? "survey_export" : "not_translations",
    surveyExport ? "This is a survey Excel export, not a translations file" : detail
  );
};

const isTranslationsSheetName = (sheet: TParsedSheet): boolean =>
  sheet.name.toLowerCase() === TRANSLATIONS_SHEET.toLowerCase();

const hasDefaultHeader = (sheet: TParsedSheet): boolean =>
  (sheet.rows[sheet.headerIndex] ?? []).some((cell) => hasDefaultMarker(cell));

/**
 * Whether a sheet's Locator column holds at least one cell that reads as a translations Locator: the
 * evidence a sheet named `Translations` needs before it is taken for a translations workbook whose
 * default marker was deleted, rather than another tool's lookup table with a column of that name. The
 * rows are the sheet's bounded data rows, read already; blank rows a translator inserted are skipped.
 */
const hasLocatorValues = (sheet: TParsedSheet): boolean => {
  const header = sheet.rows[sheet.headerIndex] ?? [];
  const locatorColumn = header.findIndex(isLocatorHeader);
  if (locatorColumn < 0) return false;
  return sheet.rows
    .slice(sheet.headerIndex + 1)
    .some((row) => canonicalLocator((row[locatorColumn] ?? "").trim()) !== null);
};

/**
 * Whether a sheet called `Translations` is a broken translations workbook rather than another tool's
 * tab of that name: it keeps the default marker the writer puts on the first language header. Its rows
 * are read here only when no Locator-bearing sheet was found; a sheet past the limits is not ours.
 */
const namedSheetLooksTranslations = (book: XLSX.WorkBook): boolean => {
  const name = book.SheetNames.find(
    (candidate) => candidate.toLowerCase() === TRANSLATIONS_SHEET.toLowerCase()
  );
  const sheet = name === undefined ? undefined : book.Sheets[name];
  if (!sheet) return false;
  try {
    const { rows } = readSheetText(sheet, { maxRows: TRANSLATIONS_MAX_ROWS });
    return rows.slice(0, 10).some((row) => row.some((cell) => hasDefaultMarker(cell)));
  } catch {
    return false;
  }
};

/**
 * A `Locator` cell alone is not enough: a survey question can be called "Locator". A translations sheet
 * is named by an Info sheet whose kind is `translations`, carries the default marker on one of its
 * language headers, or is named `Translations` and holds actual translation Locators. The name alone only
 * ranks a sheet; it does not make the workbook one, so another tool's `Translations` tab still imports as
 * a document. This keeps a survey export from being read as a broken file.
 */
const findTranslationsSheet = (
  book: XLSX.WorkBook,
  sheets: TParsedSheet[],
  info: TTranslationsInfo | null
): { sheet: TParsedSheet; named: boolean; fromInfo: boolean } => {
  const named = book.SheetNames.some((name) => name.toLowerCase() === TRANSLATIONS_SHEET.toLowerCase());
  const fromInfo = info?.kind === TRANSLATIONS_KIND;
  const corroborated = (sheet: TParsedSheet): boolean =>
    fromInfo || hasDefaultHeader(sheet) || (isTranslationsSheetName(sheet) && hasLocatorValues(sheet));
  const candidates = sheets.filter(corroborated);
  const namedCandidates = candidates.filter(isTranslationsSheetName);
  const chosen = namedCandidates.length > 0 ? namedCandidates : candidates;
  if (chosen.length === 0) {
    // A sheet the Info sheet names but the read could not find is a renamed or moved sheet, not a
    // workbook that is no translations file. A sheet that only carries the name gets the precise
    // error when it still looks like a translations file; another tool's tab of that name is not one.
    // Info saying `translations` is itself a positive marker, so that refusal stays ours even when the
    // sheet lost its Locator column.
    if (named && namedSheetLooksTranslations(book)) {
      throw new TranslationsFileError(
        "missing_locator",
        "The translations sheet has no Locator column",
        fromInfo
      );
    }
    if (fromInfo) {
      throw new TranslationsFileError(
        "missing_sheet",
        "The translations sheet could not be found; keep its name or download the file again"
      );
    }
    throw notTranslationsError(book, "The workbook is not a translations file");
  }
  if (chosen.length > 1) {
    throw new TranslationsFileError(
      "not_translations",
      "The workbook has more than one sheet that looks like a translations file"
    );
  }
  const sheet = chosen[0];
  if (!sheet) throw notTranslationsError(book, "The workbook is not a translations file");
  return { sheet, named, fromInfo };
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
