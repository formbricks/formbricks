import * as XLSX from "xlsx";
import { readSheetText } from "@/modules/survey/import/document/read-sheet";
import {
  TRANSLATIONS_FORMAT,
  TRANSLATIONS_INFO_KIND_LABEL,
  TRANSLATIONS_INFO_SHEET,
  TRANSLATIONS_KIND,
  TRANSLATIONS_LOCATOR_HEADER,
  TRANSLATIONS_MAX_ROWS,
  TRANSLATIONS_SHEET,
  clipEcho,
  hasDefaultMarker,
} from "./format";
import { canonicalLocator } from "./locator";
import { type TTranslationsInfo, type TTranslationsIssue, TranslationsFileError } from "./types";

/**
 * Finding the translations sheet in a parsed workbook (ENG-4009): which sheets to read, whether the
 * workbook is a translations file at all, and its optional Info sheet. Reading the found sheet's
 * languages and rows is `./read`.
 */

export type TParsedSheet = {
  name: string;
  origin: { row: number; column: number };
  rows: string[][];
  headerIndex: number;
};

export const cellAt = (rows: string[][], row: number, column: number): string => rows[row]?.[column] ?? "";

export const isLocatorHeader = (cell: string): boolean =>
  cell.trim().toLowerCase() === TRANSLATIONS_LOCATOR_HEADER.toLowerCase();

/**
 * Whether any cell of a sheet parsed in dense mode (as `readCheckedWorkbook` parses) shows text that
 * `matches`, read as `readSheetText` reads it. A cheap pass before a sheet is turned into rows: every
 * `.xlsx` import comes through here, and a questionnaire with no cell that could be a header must not be
 * read up to the row cap only to be told apart. Only the indices present are visited, as in
 * `textExtentOf`.
 */
export const sheetHasCell = (sheet: XLSX.WorkSheet, matches: (text: string) => boolean): boolean => {
  const data = sheet["!data"] ?? [];
  return Object.keys(data).some((rowKey) => {
    const row = data[Number(rowKey)];
    if (!row) return false;
    return Object.keys(row).some((columnKey) => {
      const cell = row[Number(columnKey)];
      return cell !== undefined && cell.t !== "e" && matches(XLSX.utils.format_cell(cell));
    });
  });
};

export const parseSheets = (book: XLSX.WorkBook): TParsedSheet[] =>
  book.SheetNames.flatMap((name) => {
    // The Info sheet is validation only, and `readInfo` ignores one past the reader's limits; reading it
    // here too would let such a sheet abort the whole preview through `readSheetText`.
    if (name.toLowerCase() === TRANSLATIONS_INFO_SHEET.toLowerCase()) return [];
    const sheet = book.Sheets[name];
    if (!sheet || !sheetHasCell(sheet, isLocatorHeader)) return [];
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
  if (!sheet || !sheetHasCell(sheet, (text) => text.trim() === "key")) return false;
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
export const readInfo = (book: XLSX.WorkBook): TInfoRead => {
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
export const findTranslationsSheet = (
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
