/**
 * The layout of the Excel export (ADR 0027), shared by its writer and its reader. Everything here is
 * read by code, so never translated.
 *
 * The texts sheet comes first: a hidden key column (header `key`), then Question ID, Type, one column
 * per language and Logic. The very hidden meta sheet tells an import how to read it back, by header,
 * so columns may be moved:
 *
 * | `format`    | `2` (`EXCEL_EXPORT_FORMAT`)                                             |
 * | `languages` | each language column's code (`default` for a survey without languages) |
 * | `headers`   | each language column's header, in the same order                       |
 * | `columns`   | the Question ID column's header, then the Type column's                |
 * | `locale`    | the locale the headers and Type cells are written in                   |
 * | `surveyId`  | the survey the file was exported from                                  |
 * | `updatedAt` | when that survey was last changed, as exported (ISO 8601)              |
 *
 * The visible Survey sheet, after Questions, holds the survey's properties for people; the import
 * never reads it.
 */

/**
 * The export's own version, written to the meta sheet; raised when its layout changes. 1 was 6.2's
 * (`EXCEL_EXPORT_EARLIER_FORMAT`), still read back: see `isEarlierExcelExportMetaLayout`.
 */
export const EXCEL_EXPORT_FORMAT = 2;

/**
 * 6.2's format (ENG-7065). Its meta sheet holds only `surveyId`, `updatedAt` and `format`, one per row from
 * A1 down with the value in B, and names no column: the texts sheet is read as 6.2 wrote it, the Question
 * ID in B and the Type in C, and each language column by the `(code)` its header ends in.
 */
export const EXCEL_EXPORT_EARLIER_FORMAT = 1;

export const EXCEL_EXPORT_META_SHEET = "formbricks";
export const EXCEL_EXPORT_KEY_HEADER = "key";
export const EXCEL_EXPORT_META_FORMAT = "format";
export const EXCEL_EXPORT_META_LANGUAGES = "languages";
export const EXCEL_EXPORT_META_HEADERS = "headers";
export const EXCEL_EXPORT_META_COLUMNS = "columns";
export const EXCEL_EXPORT_META_LOCALE = "locale";
export const EXCEL_EXPORT_META_SURVEY_ID = "surveyId";
export const EXCEL_EXPORT_META_UPDATED_AT = "updatedAt";

/** The meta sheet's labels, one per row from A1 down, in this order: what tells a workbook is an export. */
export const EXCEL_EXPORT_META_ROWS = [
  EXCEL_EXPORT_META_FORMAT,
  EXCEL_EXPORT_META_LANGUAGES,
  EXCEL_EXPORT_META_HEADERS,
  EXCEL_EXPORT_META_COLUMNS,
  EXCEL_EXPORT_META_LOCALE,
  EXCEL_EXPORT_META_SURVEY_ID,
  EXCEL_EXPORT_META_UPDATED_AT,
] as const;

/** 6.2's meta sheet labels (`EXCEL_EXPORT_EARLIER_FORMAT`), one per row from A1 down, in this order. */
export const EXCEL_EXPORT_EARLIER_META_ROWS = [
  EXCEL_EXPORT_META_SURVEY_ID,
  EXCEL_EXPORT_META_UPDATED_AT,
  EXCEL_EXPORT_META_FORMAT,
] as const;

/**
 * Whether a meta sheet reads as this version's: the labels down column A in order, this format beside
 * `format`, and a language beside `languages`. `cellAt` gives a cell's text by zero-based row and column.
 * The one rule the server's reader and the import dialog's check in the browser share.
 */
export const isExcelExportMetaLayout = (cellAt: (row: number, column: number) => string): boolean =>
  EXCEL_EXPORT_META_ROWS.every((label, row) => cellAt(row, 0) === label) &&
  cellAt(0, 1) === String(EXCEL_EXPORT_FORMAT) &&
  cellAt(EXCEL_EXPORT_META_ROWS.indexOf(EXCEL_EXPORT_META_LANGUAGES), 1).trim() !== "";

/**
 * Whether a meta sheet reads as 6.2's (`EXCEL_EXPORT_EARLIER_FORMAT`): its labels down column A in order,
 * and that format beside `format`. Shared by the server's reader and the import dialog's check, as
 * `isExcelExportMetaLayout` is.
 */
export const isEarlierExcelExportMetaLayout = (cellAt: (row: number, column: number) => string): boolean =>
  EXCEL_EXPORT_EARLIER_META_ROWS.every((label, row) => cellAt(row, 0) === label) &&
  cellAt(EXCEL_EXPORT_EARLIER_META_ROWS.indexOf(EXCEL_EXPORT_META_FORMAT), 1) ===
    String(EXCEL_EXPORT_EARLIER_FORMAT);

/**
 * What 6.2 wrote after the default language's code (`{name} ({code}) — default`), in each of its locales:
 * the format is frozen, so this list is whole. Whitespace is collapsed before it is looked up.
 */
export const EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES: ReadonlySet<string> = new Set([
  "— alapértelmezett",
  "— default",
  "— implicit",
  "— padrão",
  "— par défaut",
  "— predefinido",
  "— predeterminado",
  "— Standard",
  "— standaard",
  "— varsayılan",
  "— по умолчанию",
  "— デフォルト",
  "— 默认",
  "— 預設",
  "– standard",
]);

/**
 * A 6.2 language column's header, read: the code in its last parenthesised part, as every locale wrote it
 * (`{name} ({code})`; CJK locales with no space, full-width parentheses accepted too), and whether it is
 * the default language's, the only header 6.2 wrote with text after the code: one of
 * `EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES`. Any other text after the code, such as a reviewer's
 * (`Deutsch (de) – geprüft`), leaves it a language's column; `isBare` says nothing follows the code, as
 * 6.2 wrote every other language's header. `null` when the header names no code.
 */
export const readEarlierLanguageHeader = (
  header: string
): { code: string; isDefault: boolean; isBare: boolean } | null => {
  const match = [...header.matchAll(/[(（]([^()（）]+)[)）]/gu)].at(-1);
  const code = match?.[1]?.trim();
  if (!match || !code) return null;
  const suffix = header
    .slice(match.index + match[0].length)
    .trim()
    .replaceAll(/\s+/gu, " ");
  return { code, isDefault: EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES.has(suffix), isBare: suffix === "" };
};

/**
 * The header 6.2 gave the one text column of a survey without languages, in each of its locales: the
 * format is frozen, so this list is whole. It names no language code.
 */
export const EXCEL_EXPORT_EARLIER_TEXT_HEADERS: ReadonlySet<string> = new Set([
  "Metin",
  "Szöveg",
  "Tekst",
  "Text",
  "Texte",
  "Texto",
  "Текст",
  "テキスト",
  "文字",
  "文本",
]);

/** 6.2's texts sheet columns, as it wrote them: key, Question ID, Type, one per language, Logic. */
export const EARLIER_QUESTION_ID_COLUMN = 1;
export const EARLIER_TYPE_COLUMN = 2;
const EARLIER_FIRST_LANGUAGE_COLUMN = 3;

/**
 * A 6.2 texts sheet's language columns, from its header row (ENG-7065): the default text's first, then the
 * others, or `null` when no column can be told for the default text. Its meta sheet names no column, so
 * only a header 6.2 wrote marks the default text's column, never its place:
 *
 * - a survey without languages: column D while its header is still 6.2's for it (`Text`, in the export's
 *   language), read as `default`, when no header carries the default marker: 6.2 wrote one or the other,
 *   so a `Text` column beside a marked one is a reviewer's, left unread. Every column naming a code is
 *   then one a reviewer added;
 * - a survey with languages: the one header ending in 6.2's default marker (` — default`, in the export's
 *   language), then every other header naming a code.
 *
 * A code is read from one column only, the one whose header has 6.2's shape: its default marker, else
 * nothing after the code, else the first. Another, such as a reviewer's `Deutsch (de) – geprüft` beside
 * the exported `Deutsch (de)`, or a plain copy of the default language's column, never writes its texts.
 * `(default)` names no language: 6.2 never wrote it, and read as a code it would write over the default
 * text. Each column left unread this way is returned in `ignored`, by its header, for the import to
 * report. A code is only checked against the survey's languages when the sheet is applied, so a column
 * naming none of them is reported, never written. The one rule the server's reader and the import
 * dialog's check in the browser share.
 */
export const findEarlierLanguageColumns = (
  header: readonly string[]
): { languages: { code: string; column: number }[]; ignored: string[] } | null => {
  // Which of two columns naming one code is the export's own: 6.2's default marker, then a header with
  // nothing after the code (6.2's shape for every other language), then the first.
  const rank = ({ isDefault, isBare }: { isDefault: boolean; isBare: boolean }): number => {
    if (isDefault) return 2;
    return isBare ? 1 : 0;
  };
  const coded = new Map<string, { code: string; column: number; isDefault: boolean; isBare: boolean }>();
  const ignored: string[] = [];
  for (let column = EARLIER_FIRST_LANGUAGE_COLUMN; column < header.length; column += 1) {
    const text = (header[column] ?? "").trim();
    const read = readEarlierLanguageHeader(text);
    if (!read) continue;
    // `(default)` names no language: a column claiming the default text that 6.2's own column holds.
    if (read.code === "default") {
      ignored.push(text);
      continue;
    }
    const taken = coded.get(read.code);
    if (!taken) {
      coded.set(read.code, { ...read, column });
    } else if (rank(read) > rank(taken)) {
      ignored.push((header[taken.column] ?? "").trim());
      coded.set(read.code, { ...read, column });
    } else {
      ignored.push(text);
    }
  }
  const columns = [...coded.values()];
  const defaults = columns.filter(({ isDefault }) => isDefault);
  const others = columns.filter(({ isDefault }) => !isDefault).map(({ code, column }) => ({ code, column }));
  const hasTextColumn = EXCEL_EXPORT_EARLIER_TEXT_HEADERS.has(
    (header[EARLIER_FIRST_LANGUAGE_COLUMN] ?? "").trim()
  );
  // 6.2 wrote either the Text header or one default marker, never both: with both, the marker is the
  // export's own and the Text column one a reviewer put in front of it, left unread.
  if (hasTextColumn && defaults.length === 0) {
    return { languages: [{ code: "default", column: EARLIER_FIRST_LANGUAGE_COLUMN }, ...others], ignored };
  }
  if (defaults.length !== 1) return null;
  if (hasTextColumn) ignored.push((header[EARLIER_FIRST_LANGUAGE_COLUMN] ?? "").trim());
  return { languages: [{ code: defaults[0].code, column: defaults[0].column }, ...others], ignored };
};
