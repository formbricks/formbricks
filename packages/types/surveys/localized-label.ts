import type { TI18nString } from "../i18n";
import { type TEarlierLabels, earlierTextsIn } from "./earlier-labels";

/**
 * Answers name single and multi select, ranking and matrix options by their label in the language
 * the respondent answered in, and a language switch mid-survey changes that language (ENG-6938:
 * copied options and option show-if work "in every language"). These read an answer back to its
 * option whatever language it was given in.
 *
 * Shared by the renderer (`packages/surveys`) and the server logic engine that quotas use
 * (`apps/web/lib/surveyLogic`, ENG-6943), so the two read a stored answer the same way.
 *
 * An option's earlier texts (ADR 0069) are tried after its current ones: an answer given before an
 * editor changed the text still belongs to the option.
 */

/** An item's own label in `languageId`: `undefined` when it has none there or it is blank. */
export const getOwnLabelInLanguage = (
  value: TI18nString | undefined,
  languageId: string
): string | undefined => {
  const localized = value?.[languageId];
  return typeof localized === "string" && localized.trim() !== "" ? localized : undefined;
};

/** An item's label in `languageId`, or its `default` label when that one is missing or blank. */
export const getLabelInLanguage = (value: TI18nString | undefined, languageId: string): string =>
  getOwnLabelInLanguage(value, languageId) ?? (typeof value?.default === "string" ? value.default : "");

/** Every label an item has, in every language of the survey (empty ones left out). */
export const getAllLocalizedLabels = (value: TI18nString | undefined): string[] =>
  Object.values(value ?? {}).filter(
    (label): label is string => typeof label === "string" && label.trim() !== ""
  );

/** Every earlier text an item has, in every language. */
const allEarlier = (earlierLabels: TEarlierLabels | undefined): string[] =>
  Object.values(earlierLabels ?? {}).flat();

/**
 * The item an answer names by its label: a label of its own in `languageId` wins, then the default text
 * an untranslated item shows there, then an earlier text in that language, then a label in any other
 * language, then an earlier text in any other language. A translation goes first so that another item's
 * default text, standing in for a blank translation, cannot take the answer.
 */
export const findByLocalizedLabel = <TItem extends { label?: TI18nString; earlierLabels?: TEarlierLabels }>(
  items: readonly TItem[],
  value: string,
  languageId: string
): TItem | undefined =>
  items.find((item) => getOwnLabelInLanguage(item.label, languageId) === value) ??
  items.find((item) => getLabelInLanguage(item.label, languageId) === value) ??
  items.find((item) => earlierTextsIn(item.earlierLabels, languageId).includes(value)) ??
  items.find((item) => getAllLocalizedLabels(item.label).includes(value)) ??
  items.find((item) => allEarlier(item.earlierLabels).includes(value));

/**
 * `findByLocalizedLabel` for many values over the same items and language: the items are read once, so a
 * caller looking up each of n items' texts does O(n) work rather than O(n²).
 */
export const localizedLabelIndex = <TItem extends { label?: TI18nString; earlierLabels?: TEarlierLabels }>(
  items: readonly TItem[],
  languageId: string
): ((value: string) => TItem | undefined) => {
  const tiers = [
    (item: TItem) => [getOwnLabelInLanguage(item.label, languageId) ?? []].flat(),
    (item: TItem) => [getLabelInLanguage(item.label, languageId)],
    (item: TItem) => earlierTextsIn(item.earlierLabels, languageId),
    (item: TItem) => getAllLocalizedLabels(item.label),
    (item: TItem) => allEarlier(item.earlierLabels),
  ].map((textsOf) => {
    const firstByText = new Map<string, TItem>();
    for (const item of items) {
      for (const text of textsOf(item)) if (!firstByText.has(text)) firstByText.set(text, item);
    }
    return firstByText;
  });
  return (value) => {
    for (const tier of tiers) {
      const item = tier.get(value);
      if (item) return item;
    }
    return undefined;
  };
};

/**
 * The key a matrix answer stores a row under: the row's label in `languageId` first, then in any
 * other language (a language switch after the matrix was answered keeps its keys in the language it
 * was answered in). `undefined` when the answer has no entry for the row.
 */
export const findMatrixRowKey = (
  rowLabel: TI18nString | undefined,
  answer: Record<string, unknown>,
  languageId: string,
  earlierLabels?: TEarlierLabels
): string | undefined =>
  [
    getLabelInLanguage(rowLabel, languageId),
    ...earlierTextsIn(earlierLabels, languageId),
    ...getAllLocalizedLabels(rowLabel),
    ...allEarlier(earlierLabels),
  ].find((label) => label in answer);

/**
 * The key of a matrix answer each row's cell is stored under, by row (the row object, not its id: two
 * rows may share an id). Each key belongs to the one row it names in `languageId`
 * (`findByLocalizedLabel`), so rows that share a text across languages, or one row's earlier text that is
 * another's current one, never read each other's cell. A row whose own key is missing gets none; keys
 * that name no row are left out.
 */
export const matrixRowKeysOf = <TRow extends { label?: TI18nString; earlierLabels?: TEarlierLabels }>(
  rows: readonly TRow[],
  answer: Record<string, unknown>,
  languageId: string
): Map<TRow, string> => {
  const ownerOf = new Map(
    Object.keys(answer).map((key) => [key, findByLocalizedLabel(rows, key, languageId)])
  );
  const keys = new Map<TRow, string>();
  for (const row of rows) {
    const key = [
      getLabelInLanguage(row.label, languageId),
      ...earlierTextsIn(row.earlierLabels, languageId),
      ...getAllLocalizedLabels(row.label),
      ...allEarlier(row.earlierLabels),
    ].find((label) => ownerOf.get(label) === row);
    if (key !== undefined) keys.set(row, key);
  }
  return keys;
};
