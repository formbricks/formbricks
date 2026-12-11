/**
 * The translations workbook's layout (ENG-4009). Everything here is read by code, so the constants are
 * stable English; the language names in the headers are the exporting user's language.
 *
 * The workbook is deliberately free of hidden state: the `Translations` sheet holds everything the
 * import needs, and the visible `Info` sheet is only a validation and instruction sheet. A user may
 * export the workbook to another spreadsheet tool and back; the import must still work if `Info` is
 * gone. The survey id in `Info` is a check, never a dependency.
 */

/** The workbook's own version, written to `Info` and raised when its layout changes. */
export const TRANSLATIONS_FORMAT = 1;

export const TRANSLATIONS_SHEET = "Translations";
export const TRANSLATIONS_INFO_SHEET = "Info";
export const TRANSLATIONS_LOCATOR_HEADER = "Locator";
export const TRANSLATIONS_KIND = "translations";
export const TRANSLATIONS_FILE_EXTENSION = "xlsx";
export const TRANSLATIONS_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Excel's own cell limit. A longer text is cut and marked with the file's truncated suffix. */
export const TRANSLATIONS_MAX_CELL_CHARS = 32_767;

/**
 * The most rows a translations sheet may hold: one per text. A survey's texts are bounded by the v3
 * request's 50,000 array items (choices, matrix rows and columns are items too), so a workbook the editor
 * exported always fits. The document reader's 5,000-row cap is for questionnaires and too low here: a
 * 50-question survey with 100 options each is 5,000 texts on its own. The cells' total characters stay
 * held to `EXCEL_EXPORT_IMPORT_MAX_TEXT_CHARS`, which bounds the processing.
 */
export const TRANSLATIONS_MAX_ROWS = 50_000;

/**
 * The number of per-cell warnings one preview may carry. A maximum-size file can hold a quarter of a
 * million cells, each with a warning; the preview shows the first hundred, so the rest is response bulk
 * no one reads. The changes themselves are not capped: every applied cell is in the preview's rows.
 */
export const TRANSLATIONS_MAX_REPORTED_ISSUES = 20_000;

/** What a warning may echo of a file value: its own text, bounded, since the file is not trusted. */
export const MAX_ECHOED_TEXT_CHARS = 200;

export const clipEcho = (text: string): string =>
  text.length > MAX_ECHOED_TEXT_CHARS ? `${text.slice(0, MAX_ECHOED_TEXT_CHARS)}…` : text;

/** The marker on the default-language header. Accepts the em dash and a plain hyphen. */
export const TRANSLATIONS_DEFAULT_MARKER = "— default";

/** The `Info` sheet's labels, in column A, from row 1 down. */
export const TRANSLATIONS_INFO_ROWS = [
  "format",
  "kind",
  "surveyId",
  "default",
  "languages",
  "downloadedAt",
  "locale",
] as const;

/** The `Info` label whose value names the file's kind. */
export const TRANSLATIONS_INFO_KIND_LABEL = "kind";

export type TTranslationsInfoField = (typeof TRANSLATIONS_INFO_ROWS)[number];

export interface TTranslationsLanguageHeader {
  name: string;
  code: string;
  isDefault: boolean;
}

const DEFAULT_WORD = "default";
const TRAILING_PARENTHESES = /^(.*)\(([^()]+)\)\s*$/;
const BARE_CODE = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8}){0,3}$/;

/**
 * Where the `— default` / `- default` marker starts in a header, or `null`. Scanned, not matched with a
 * backtracking regex: a header can be long, and the marker is only its last two words.
 */
const defaultMarkerStart = (text: string): number | null => {
  const trimmed = text.trim();
  if (!trimmed.toLowerCase().endsWith(DEFAULT_WORD)) return null;
  const beforeWord = trimmed.slice(0, -DEFAULT_WORD.length).trimEnd();
  if (!beforeWord.endsWith("—") && !beforeWord.endsWith("-")) return null;
  return beforeWord.length - 1;
};

/**
 * A language header as the sheet writes it: `Arabic (ar-SA)`, `Arabic (ar-SA) — default`, or a bare
 * `ar-SA`. The last parenthesised group is the code, so a language name that itself holds parentheses
 * (`Chinese (Simplified) (zh-Hans-CN)`) still reads its code. `null` when no code can be read.
 */
export const parseLanguageHeader = (header: string): TTranslationsLanguageHeader | null => {
  const trimmed = header.trim();
  if (!trimmed) return null;

  const markerStart = defaultMarkerStart(trimmed);
  const isDefault = markerStart !== null;
  const withoutMarker = (markerStart === null ? trimmed : trimmed.slice(0, markerStart)).trim();
  if (!withoutMarker) return null;

  const parenthesised = TRAILING_PARENTHESES.exec(withoutMarker);
  const code = (parenthesised?.[2] ?? (BARE_CODE.test(withoutMarker) ? withoutMarker : "")).trim();
  if (!code) return null;

  const name = (parenthesised?.[1] ?? withoutMarker).trim() || code;
  return { name, code, isDefault };
};

/** A language header as the writer spells it. */
export const formatLanguageHeader = ({ name, code, isDefault }: TTranslationsLanguageHeader): string => {
  const label = name && name !== code ? `${name} (${code})` : code;
  return isDefault ? `${label} ${TRANSLATIONS_DEFAULT_MARKER}` : label;
};

/** Whether a header names the translations workbook's default language. */
export const hasDefaultMarker = (header: string): boolean => defaultMarkerStart(header) !== null;

/** A file name that says what the file is and is safe on every platform the dashboard supports. */
export const getTranslationsFileName = (surveyName: string): string => {
  const base = surveyName
    // eslint-disable-next-line no-control-regex -- the control characters are exactly what a file name must not carry
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 120);
  return `${base || "survey"} - translations.${TRANSLATIONS_FILE_EXTENSION}`;
};
