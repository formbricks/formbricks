import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import type { TI18nString } from "@formbricks/types/i18n";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TEarlierLabels } from "@formbricks/types/surveys/earlier-labels";
import { getAllLocalizedLabels, localizedLabelIndex } from "@formbricks/types/surveys/localized-label";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

/**
 * Response filters on options named by text (ADR 0069). Answers store the option text the respondent saw,
 * in their language, and an option keeps the texts an editor replaced as earlier texts. A filter on an
 * option therefore matches every text it has: each language's and each earlier one. Used by
 * `buildWhereClause` (`./where-clause`).
 */

/** An option a filter names by text: a choice, a ranking option, a matrix row or column. */
export type TTextOption = { id: string; label?: TI18nString; earlierLabels?: TEarlierLabels };

export type TFilterElement = ReturnType<typeof getElementsFromBlocks>[number] | undefined;

/** Every text an answer may hold for an option: its text in each language and its earlier texts (ADR 0069). */
export const optionTexts = (option: TTextOption): string[] => [
  ...new Set([...getAllLocalizedLabels(option.label), ...Object.values(option.earlierLabels ?? {}).flat()]),
];

/** The options of an element whose answers store option texts, which an option filter names. */
export const textOptionsOf = (element: TFilterElement): readonly TTextOption[] =>
  element?.type === TSurveyElementTypeEnum.MultipleChoiceMulti ||
  element?.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
  element?.type === TSurveyElementTypeEnum.Ranking
    ? element.choices
    : [];

/**
 * The response languages a filter tells apart: the survey's non-default language codes. A response in
 * any other language (none, `default`, the default language's code, an unknown one) reads its answers in
 * the default language, as the summary does (`getLanguageCode`).
 */
export const filterLanguagesOf = (survey: Pick<TSurvey, "languages">): string[] =>
  (survey.languages ?? []).filter((language) => !language.default).map((language) => language.language.code);

/**
 * A text an answer may store an option as, with the condition on the response's language under which the
 * text names that option. `where` is absent when it does in every language.
 */
export type TStoredText<TValue> = { text: TValue | string; where?: Prisma.ResponseWhereInput };

/** The option a text names in a response language, as `findByLocalizedLabel` reads it. */
type TNamedIn = (text: string, language: string) => TTextOption | undefined;

/** `TNamedIn` for `options`, indexed once for the default language and each of `languages`. */
const namedInOf = (options: readonly TTextOption[], languages: readonly string[]): TNamedIn => {
  const indexes = new Map(
    ["default", ...languages].map((language) => [language, localizedLabelIndex(options, language)])
  );
  return (text, language) => indexes.get(language)?.(text);
};

/**
 * The response languages in which `text` names `option`, read the way the summary reads it
 * (`findByLocalizedLabel` in the response's language): two options may share a text across languages,
 * say "Rot" as one's German text and another's default one. `null` when it names it in none. Null-safe,
 * so it can be negated: a response without a language is in the default language, never in another.
 */
const languageWhere = (
  namedIn: TNamedIn,
  option: TTextOption,
  text: string,
  languages: readonly string[]
): Prisma.ResponseWhereInput | undefined | null => {
  const names = (language: string) => namedIn(text, language)?.id === option.id;
  const elsewhere = languages.filter((language) => !names(language));
  if (names("default")) {
    if (elsewhere.length === 0) return undefined;
    return { OR: [{ language: null }, { NOT: { language: { in: elsewhere, mode: "insensitive" } } }] };
  }
  const named = languages.filter(names);
  if (named.length === 0) return null;
  return { AND: [{ NOT: { language: null } }, { language: { in: named, mode: "insensitive" } }] };
};

/** Every text of `option`, each under the response languages where it names that option. */
const textsNaming = <TValue extends string | number = string>(
  namedIn: TNamedIn,
  option: TTextOption,
  languages: readonly string[]
): TStoredText<TValue>[] =>
  optionTexts(option).flatMap((text) => {
    const where = languageWhere(namedIn, option, text, languages);
    if (where === null) return [];
    return where ? [{ text, where }] : [{ text }];
  });

/**
 * The texts an answer may store a filter value as: every text of the option the value names, so an
 * answer given in another language or before an editor changed the text matches, each under the response
 * languages where it names that option. A value that names no option (a number, an id, a text no option
 * has) is matched as itself. The options are indexed once, for every value the returned function reads.
 */
export const storedTextsResolverOf = (
  options: readonly TTextOption[],
  languages: readonly string[]
): (<TValue extends string | number>(value: TValue) => TStoredText<TValue>[]) => {
  const namedIn = namedInOf(options, languages);
  return <TValue extends string | number>(value: TValue): TStoredText<TValue>[] => {
    // `namedIn(value, "default")` is `findByLocalizedLabel(options, value, "default")`, indexed.
    const option = typeof value === "string" ? namedIn(value, "default") : undefined;
    if (!option) return [{ text: value }];
    return textsNaming<TValue>(namedIn, option, languages);
  };
};

/**
 * The texts that name an option other than `selectedIds`, each under the response languages where it
 * does: an answer holding one holds that option, not a selected one or a write-in.
 */
export const textsOfOptionsOtherThan = (
  options: readonly TTextOption[],
  selectedIds: ReadonlySet<string | undefined>,
  languages: readonly string[]
): TStoredText<string>[] => {
  const namedIn = namedInOf(options, languages);
  return [
    ...new Map(
      options
        .filter((option) => !selectedIds.has(option.id))
        .flatMap((option) => textsNaming(namedIn, option, languages))
        .map((stored) => [JSON.stringify(stored), stored])
    ).values(),
  ];
};

/** "The answer at `path` is not `stored`", where it names its option: outside those languages, it is not. */
export const notStoredAt = (path: string[], stored: TStoredText<string>): Prisma.ResponseWhereInput => ({
  NOT: whereStored(stored, { data: { path, equals: stored.text } }),
});

/** `clause` for a stored text, narrowed to the response languages where the text names its option. */
export const whereStored = (
  stored: Pick<TStoredText<unknown>, "where">,
  clause: Prisma.ResponseWhereInput
): Prisma.ResponseWhereInput => (stored.where ? { AND: [clause, stored.where] } : clause);

/**
 * "The answer holds each of `values`": one `array_contains` for the values stored only as themselves,
 * and for a value whose option has other texts, any one of them.
 */
export const containsEachClauses = (
  key: string,
  options: readonly TTextOption[],
  values: (string | number)[],
  languages: readonly string[],
  spend: (count: number) => void
): Prisma.ResponseWhereInput[] => {
  const plain: (string | number)[] = [];
  const alternatives: TStoredText<string | number>[][] = [];
  const storedTextsOf = storedTextsResolverOf(options, languages);
  for (const value of values) {
    const texts = storedTextsOf(value);
    if (texts.length === 1 && texts[0].text === value && !texts[0].where) plain.push(value);
    else alternatives.push(texts);
  }
  spend(alternatives.reduce((count, texts) => count + texts.length, 0));
  return [
    ...(plain.length > 0 ? [{ data: { path: [key], array_contains: plain } }] : []),
    ...alternatives.map((texts) => ({
      OR: texts.map((stored) =>
        whereStored(stored, { data: { path: [key], array_contains: [stored.text] } })
      ),
    })),
  ];
};

/** "The row stored under `row` holds `cell`", in the response languages where both name their option. */
const matrixCellClause = (
  key: string,
  row: TStoredText<string>,
  cell: TStoredText<string>
): Prisma.ResponseWhereInput => {
  const conditions = [row.where, cell.where].filter((where) => where !== undefined);
  const clause = { data: { path: [key, row.text], equals: cell.text } };
  return conditions.length === 0 ? clause : { AND: [clause, ...conditions] };
};

/**
 * A matrix filter: each row holds its column. A row and a column match by any of their texts, in every
 * language and earlier ones included (ADR 0069), each in the response languages where it names them.
 */
export const matrixClauses = (
  key: string,
  element: TFilterElement,
  value: Record<string, string>,
  languages: readonly string[],
  spend: (count: number) => void
): Prisma.ResponseWhereInput[] => {
  const matrix = element?.type === TSurveyElementTypeEnum.Matrix ? element : undefined;
  const rowTextsOf = matrix ? storedTextsResolverOf(matrix.rows, languages) : undefined;
  const columnTextsOf = matrix ? storedTextsResolverOf(matrix.columns, languages) : undefined;
  return Object.entries(value).map(([rowLabel, column]) => {
    const rowKeys = rowTextsOf ? rowTextsOf(rowLabel) : [{ text: rowLabel }];
    const columnTexts = columnTextsOf ? columnTextsOf(column) : [{ text: column }];
    spend(rowKeys.length * columnTexts.length);
    const cells = rowKeys.flatMap((row) => columnTexts.map((cell) => matrixCellClause(key, row, cell)));
    return cells.length === 1 ? cells[0] : { OR: cells };
  });
};
