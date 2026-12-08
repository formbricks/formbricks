import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TEarlierLabels } from "@formbricks/types/surveys/earlier-labels";
import { findByLocalizedLabel, getAllLocalizedLabels } from "@formbricks/types/surveys/localized-label";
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
  element?.type === "multipleChoiceMulti" ||
  element?.type === "multipleChoiceSingle" ||
  element?.type === "ranking"
    ? element.choices
    : [];

/**
 * The texts an answer may store a filter value as: every text of the option the value names, so an
 * answer given in another language or before an editor changed the text matches. A value that names
 * no option (a number, an id, a text no option has) is matched as itself.
 */
export const storedTextsOf = <TValue extends string | number>(
  options: readonly TTextOption[],
  value: TValue
): (TValue | string)[] => {
  const option = typeof value === "string" ? findByLocalizedLabel(options, value, "default") : undefined;
  return option ? optionTexts(option) : [value];
};

/**
 * "The answer holds each of `values`": one `array_contains` for the values stored only as themselves,
 * and for a value whose option has other texts, any one of them.
 */
export const containsEachClauses = (
  key: string,
  options: readonly TTextOption[],
  values: (string | number)[],
  spend: (count: number) => void
): Prisma.ResponseWhereInput[] => {
  const plain: (string | number)[] = [];
  const alternatives: (string | number)[][] = [];
  for (const value of values) {
    const texts = storedTextsOf(options, value);
    if (texts.length === 1 && texts[0] === value) plain.push(value);
    else alternatives.push(texts);
  }
  spend(alternatives.reduce((count, texts) => count + texts.length, 0));
  return [
    ...(plain.length > 0 ? [{ data: { path: [key], array_contains: plain } }] : []),
    ...alternatives.map((texts) => ({
      OR: texts.map((text) => ({ data: { path: [key], array_contains: [text] } })),
    })),
  ];
};

/**
 * A matrix filter: each row holds its column. A row and a column match by any of their texts, in every
 * language and earlier ones included (ADR 0069).
 */
export const matrixClauses = (
  key: string,
  element: TFilterElement,
  value: Record<string, string>,
  spend: (count: number) => void
): Prisma.ResponseWhereInput[] => {
  const matrix = element?.type === "matrix" ? element : undefined;
  return Object.entries(value).map(([rowLabel, column]) => {
    const rowKeys = matrix ? storedTextsOf(matrix.rows, rowLabel) : [rowLabel];
    const columnTexts = matrix ? storedTextsOf(matrix.columns, column) : [column];
    spend(rowKeys.length * columnTexts.length);
    const cells = rowKeys.flatMap((rowKey) =>
      columnTexts.map((text) => ({ data: { path: [key, rowKey], equals: text } }))
    );
    return cells.length === 1 ? cells[0] : { OR: cells };
  });
};
