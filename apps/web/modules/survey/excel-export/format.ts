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
 * What 6.2 wrote after the default language's code (`{name} ({code}) — default`), in each of its locales,
 * and the locale that wrote it: each locale wrote its own, and the format is frozen, so this list is whole.
 * Whitespace is collapsed before it is looked up.
 */
export const EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES: ReadonlyMap<string, string> = new Map([
  ["— alapértelmezett", "hu-HU"],
  ["— default", "en-US"],
  ["— implicit", "ro-RO"],
  ["— padrão", "pt-BR"],
  ["— par défaut", "fr-FR"],
  ["— predefinido", "pt-PT"],
  ["— predeterminado", "es-ES"],
  ["— Standard", "de-DE"],
  ["— standaard", "nl-NL"],
  ["— varsayılan", "tr-TR"],
  ["— по умолчанию", "ru-RU"],
  ["— デフォルト", "ja-JP"],
  ["— 默认", "zh-Hans-CN"],
  ["— 預設", "zh-Hant-TW"],
  ["– standard", "sv-SE"],
]);

/**
 * The longest code a 6.2 header's parentheses are read as: RFC 5646 asks implementations to handle language
 * tags of up to 35 characters. A longer parenthesised part, such as a reviewer's note, names no language.
 */
const EARLIER_LANGUAGE_CODE_MAX_CHARS = 35;

/**
 * A 6.2 language column's header, read: the code in its last parenthesised part, as every locale wrote it
 * (`{name} ({code})`; CJK locales with no space, full-width parentheses accepted too), and, for the default
 * language's, the only header 6.2 wrote with text after the code (one of
 * `EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES`), the locale the export was written in. Any other text after the
 * code, such as a reviewer's (`Deutsch (de) – geprüft`), leaves it a language's column; `isBare` says
 * nothing follows the code, as 6.2 wrote every other language's header. `null` when the header names no
 * code, or one longer than `EARLIER_LANGUAGE_CODE_MAX_CHARS`.
 */
export const readEarlierLanguageHeader = (
  header: string
): { code: string; isDefault: boolean; isBare: boolean; locale: string | null } | null => {
  const match = [...header.matchAll(/[(（]([^()（）]+)[)）]/gu)].at(-1);
  const code = match?.[1]?.trim();
  if (!match || !code || code.length > EARLIER_LANGUAGE_CODE_MAX_CHARS) return null;
  const suffix = header
    .slice(match.index + match[0].length)
    .trim()
    .replaceAll(/\s+/gu, " ");
  const locale = EXCEL_EXPORT_EARLIER_DEFAULT_SUFFIXES.get(suffix) ?? null;
  return { code, isDefault: locale !== null, isBare: suffix === "", locale };
};

/**
 * The header 6.2 gave the one text column of a survey without languages, in each of its locales, and the
 * locales that wrote it: several share one (`Text`, `Texto`). The format is frozen, so this list is whole.
 * It names no language code.
 */
export const EXCEL_EXPORT_EARLIER_TEXT_HEADERS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Metin", ["tr-TR"]],
  ["Szöveg", ["hu-HU"]],
  ["Tekst", ["nl-NL"]],
  ["Text", ["de-DE", "en-US", "ro-RO", "sv-SE"]],
  ["Texte", ["fr-FR"]],
  ["Texto", ["es-ES", "pt-BR", "pt-PT"]],
  ["Текст", ["ru-RU"]],
  ["テキスト", ["ja-JP"]],
  ["文字", ["zh-Hant-TW"]],
  ["文本", ["zh-Hans-CN"]],
]);

/** 6.2's texts sheet columns, as it wrote them: key, Question ID, Type, one per language, Logic. */
export const EARLIER_QUESTION_ID_COLUMN = 1;
export const EARLIER_TYPE_COLUMN = 2;
const EARLIER_FIRST_LANGUAGE_COLUMN = 3;

type TEarlierCandidate = {
  code: string;
  column: number;
  isDefault: boolean;
  locale: string | null;
  rank: number;
};

// How much a header looks like the export's own: 6.2's default marker, then nothing after the code
// (6.2's shape for every other language), then anything else.
const rankEarlierHeader = ({ isDefault, isBare }: { isDefault: boolean; isBare: boolean }): number => {
  if (isDefault) return 2;
  return isBare ? 1 : 0;
};

/** Every header past Type naming a code, by code, and the columns naming `(default)`: no language. */
const readEarlierCandidates = (
  header: readonly string[]
): { byCode: Map<string, TEarlierCandidate[]>; noLanguage: number[] } => {
  const byCode = new Map<string, TEarlierCandidate[]>();
  const noLanguage: number[] = [];
  for (let column = EARLIER_FIRST_LANGUAGE_COLUMN; column < header.length; column += 1) {
    const read = readEarlierLanguageHeader((header[column] ?? "").trim());
    if (!read) continue;
    // `(default)` names no language: a column claiming the default text that 6.2's own column holds.
    if (read.code === "default") {
      noLanguage.push(column);
      continue;
    }
    const candidate = { ...read, column, rank: rankEarlierHeader(read) };
    const candidates = byCode.get(read.code);
    if (candidates) candidates.push(candidate);
    else byCode.set(read.code, [candidate]);
  }
  return { byCode, noLanguage };
};

type TEarlierLanguage = {
  code: string;
  column: number | null;
  isDefault: boolean;
  locales: string[];
  tied: number[];
};

/**
 * Each code's column, in the order the header first names it: the one of the highest rank, or `null` when
 * two share that rank (`tied`, which one is the export's would be a guess). `unread` are the columns of a
 * lower rank, whose texts the chosen column holds.
 */
const chooseEarlierColumns = (
  byCode: ReadonlyMap<string, TEarlierCandidate[]>
): { languages: TEarlierLanguage[]; unread: number[] } => {
  const languages: TEarlierLanguage[] = [];
  const unread: number[] = [];
  for (const [code, candidates] of byCode) {
    const top = Math.max(...candidates.map((candidate) => candidate.rank));
    const best = candidates.filter((candidate) => candidate.rank === top);
    for (const candidate of candidates) if (candidate.rank !== top) unread.push(candidate.column);
    languages.push({
      code,
      column: best.length === 1 ? best[0].column : null,
      isDefault: best[0].isDefault,
      locales: [...new Set(best.flatMap(({ locale }) => (locale === null ? [] : [locale])))],
      tied: best.length === 1 ? [] : best.map(({ column }) => column),
    });
  }
  return { languages, unread };
};

/**
 * A 6.2 texts sheet's language columns, from its header row (ENG-7065): the default text's first, then the
 * others, or `null` when no column can be told for the default text. Its meta sheet names no column, so
 * only a header 6.2 wrote marks the default text's column, never its place:
 *
 * - a survey without languages: column D while its header is still 6.2's for it (`Text`, in the export's
 *   language), read as `default`, when no header carries the default marker: 6.2 wrote one or the other,
 *   so a `Text` column beside a marked one is a reviewer's, left unread, as is any `Text` column past D.
 *   Every column naming a code is then one a reviewer added;
 * - a survey with languages: the one header ending in 6.2's default marker (` — default`, in the export's
 *   language), then every other header naming a code.
 *
 * A code is read from one column only, the one whose header has 6.2's shape: its default marker, else
 * nothing after the code. Another, such as a reviewer's `Deutsch (de) – geprüft` beside the exported
 * `Deutsch (de)`, never writes its texts: it is returned in `ignored`, by its header and in column
 * order, for the import to report. When two columns have the same shape, such as a reviewer's
 * `Comments (de)` beside `Deutsch (de)` or a plain copy of a column, neither is read, since which one is
 * the export's would be a guess: the language keeps its place with no column, and its headers are
 * returned in `ambiguous`, so the file still reads as the export it is. `(default)` names no language:
 * 6.2 never wrote it, and read as a code it would write over the default text, so it is `ignored` too.
 * A code is only checked against the survey's languages when the sheet is applied, so a column naming
 * none of them is reported, never written.
 *
 * `locales` are the locales the header says the export was written in, to read its Type cells back:
 * the default marker's, the ones that wrote its `Text` header, or none.
 *
 * The one rule the server's reader and the import dialog's check in the browser share.
 */
export const findEarlierLanguageColumns = (
  header: readonly string[]
): {
  languages: { code: string; column: number | null }[];
  ignored: string[];
  ambiguous: { code: string; headers: string[] }[];
  locales: readonly string[];
} | null => {
  const textOf = (column: number): string => (header[column] ?? "").trim();
  const { byCode, noLanguage } = readEarlierCandidates(header);
  const { languages, unread } = chooseEarlierColumns(byCode);
  // A `Text` header past D names no code: a copy of the default text's column a reviewer added, unread.
  const textCopies = header
    .map((_, column) => column)
    .filter(
      (column) =>
        column > EARLIER_FIRST_LANGUAGE_COLUMN && EXCEL_EXPORT_EARLIER_TEXT_HEADERS.has(textOf(column))
    );
  const ignoredColumns = [...noLanguage, ...unread, ...textCopies];
  const defaults = languages.filter(({ isDefault }) => isDefault);
  const others = languages
    .filter(({ isDefault }) => !isDefault)
    .map(({ code, column }) => ({ code, column }));
  const ambiguous = languages
    .filter(({ tied }) => tied.length > 0)
    .map(({ code, tied }) => ({ code, headers: tied.map(textOf) }));
  const textLocales = EXCEL_EXPORT_EARLIER_TEXT_HEADERS.get(textOf(EARLIER_FIRST_LANGUAGE_COLUMN));
  const ignored = (): string[] => ignoredColumns.toSorted((a, b) => a - b).map(textOf);
  // 6.2 wrote either the Text header or one default marker, never both: with both, the marker is the
  // export's own and the Text column one a reviewer put in front of it, left unread.
  if (textLocales && defaults.length === 0) {
    return {
      languages: [{ code: "default", column: EARLIER_FIRST_LANGUAGE_COLUMN }, ...others],
      ignored: ignored(),
      ambiguous,
      locales: textLocales,
    };
  }
  // The marker names one language; two languages marked tell no default text.
  if (defaults.length !== 1) return null;
  const [marked] = defaults;
  if (textLocales) ignoredColumns.push(EARLIER_FIRST_LANGUAGE_COLUMN);
  return {
    languages: [{ code: marked.code, column: marked.column }, ...others],
    ignored: ignored(),
    ambiguous,
    locales: marked.locales,
  };
};
