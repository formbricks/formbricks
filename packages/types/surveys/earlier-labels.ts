/**
 * Earlier texts (ADR 0069, GLOSSARY "Earlier text").
 *
 * Responses store the option text the respondent saw, not the option's id. When an editor unlocks and
 * changes an option text on a published survey, the option keeps the replaced text under
 * `earlierLabels[language]`, so answers given with it still match the option.
 *
 * Only the server writes them: `applyEarlierLabels` runs on every write path next to `carryOverCodes`,
 * carries the stored lists over by option id and ignores whatever the client sent, so a client that
 * does not know the field cannot wipe or invent one.
 *
 * Pure and Zod-free over loosely typed input, like `./published-lock`, so the server and the editor
 * share it.
 */
import type { TOptionListKey } from "./show-if";

/** Per option and language. A rename past it is refused by the published lock (`option_text_rename_limit`). */
export const MAX_EARLIER_LABELS_PER_LANGUAGE = 20;

export type TEarlierLabels = Record<string, string[]>;

export type { TOptionListKey };

/** The lists an element keeps its options in: choices (and ranking items), matrix rows and columns. */
export const OPTION_LIST_KEYS = ["choices", "rows", "columns"] as const satisfies readonly TOptionListKey[];

export type TRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** How texts are compared everywhere an answer is matched to an option (the export's matcher too). */
export const normalizeOptionText = (text: string): string => text.normalize("NFC").trim();

/** An option's earlier texts in `language` (the language code, `default` included). */
export const earlierTextsIn = (earlierLabels: TEarlierLabels | undefined, language: string): string[] =>
  new Map(Object.entries(earlierLabels ?? {})).get(language) ?? [];

/** The option's stored earlier texts, keeping only well-formed, non-empty strings. */
export const earlierLabelsOf = (option: unknown): TEarlierLabels => {
  if (!isRecord(option) || !isRecord(option.earlierLabels)) return {};
  const result: TEarlierLabels = {};
  for (const [language, texts] of Object.entries(option.earlierLabels)) {
    if (!Array.isArray(texts)) continue;
    const kept = texts.filter((text): text is string => typeof text === "string" && text.trim() !== "");
    if (kept.length > 0) result[language] = kept;
  }
  return result;
};

/** An option's label as plain text per language, leaving out anything that is not a string. */
export const labelOf = (option: TRecord): Record<string, string> =>
  isRecord(option.label)
    ? Object.fromEntries(
        Object.entries(option.label).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      )
    : {};

const textIn = (label: Record<string, string>, language: string): string | undefined =>
  new Map(Object.entries(label)).get(language);

/**
 * The earlier texts `next` should carry, given the stored option it replaces (or `undefined` for an
 * option the stored survey does not have). A text replaced on a published survey is appended; a text the
 * option has again now is dropped from the list, since the current text matches first anyway.
 */
export const nextEarlierLabels = (
  storedOption: TRecord | undefined,
  nextOption: TRecord,
  isPublished: boolean
): TEarlierLabels => {
  if (!storedOption) return {};
  const earlier = earlierLabelsOf(storedOption);
  const nextLabel = labelOf(nextOption);

  if (isPublished) {
    for (const [language, storedText] of Object.entries(labelOf(storedOption))) {
      const nextText = textIn(nextLabel, language);
      if (storedText.trim() === "" || nextText === undefined || nextText === storedText) continue;
      const list = earlierTextsIn(earlier, language);
      // Compared exactly, as the readers that match answers compare: a text that differs only in its
      // Unicode form is still another stored answer.
      if (!list.includes(storedText)) earlier[language] = [...list, storedText];
    }
  }

  const result: TEarlierLabels = {};
  for (const [language, texts] of Object.entries(earlier)) {
    const current = textIn(nextLabel, language);
    const kept = current === undefined ? texts : texts.filter((text) => text !== current);
    if (kept.length > 0) result[language] = kept;
  }
  return result;
};

type TOptionVisitor = (elementId: string, list: TOptionListKey, option: TRecord) => TRecord;

const mapElementOptions = (element: TRecord, visit: TOptionVisitor): TRecord => {
  if (typeof element.id !== "string") return element;
  const elementId = element.id;
  let changed = element;
  for (const list of OPTION_LIST_KEYS) {
    const options = element[list];
    if (!Array.isArray(options)) continue;
    changed = {
      ...changed,
      [list]: options.map((option: unknown) => (isRecord(option) ? visit(elementId, list, option) : option)),
    };
  }
  return changed;
};

/** Calls `visit` on every option of every element in `blocks` and returns the blocks with its results. */
const mapOptions = <TBlock>(blocks: readonly TBlock[], visit: TOptionVisitor): TBlock[] =>
  blocks.map((block) => {
    if (!isRecord(block) || !Array.isArray(block.elements)) return block;
    const elements = block.elements.map((element: unknown) =>
      isRecord(element) ? mapElementOptions(element, visit) : element
    );
    return { ...block, elements };
  });

const optionKey = (elementId: string, list: TOptionListKey, optionId: unknown): string | undefined =>
  typeof optionId === "string" ? JSON.stringify([elementId, list, optionId]) : undefined;

/**
 * `nextBlocks` with every option's `earlierLabels` set by the server: carried over from the stored
 * option with the same question, list and id, plus the texts this save replaces on a published survey.
 * Whatever the client sent for the field is ignored.
 */
export const applyEarlierLabels = <TBlock>(
  stored: { status: string; blocks: readonly unknown[] },
  nextBlocks: readonly TBlock[]
): TBlock[] => {
  const storedOptions = new Map<string, TRecord>();
  mapOptions(stored.blocks, (elementId, list, option) => {
    const key = optionKey(elementId, list, option.id);
    if (key !== undefined && !storedOptions.has(key)) storedOptions.set(key, option);
    return option;
  });
  const isPublished = stored.status !== "draft";

  return mapOptions(nextBlocks, (elementId, list, option) => {
    const { earlierLabels: _sent, ...rest } = option;
    const key = optionKey(elementId, list, option.id);
    const storedOption = key === undefined ? undefined : storedOptions.get(key);
    const earlier = nextEarlierLabels(storedOption, option, isPublished);
    return Object.keys(earlier).length > 0 ? { ...rest, earlierLabels: earlier } : rest;
  });
};

/**
 * `blocks` with no earlier texts, for a survey that has no answers yet: a new survey, or a copy, whose
 * answers can only ever carry its own texts. Whatever the client sent for the field is ignored.
 */
export const withoutEarlierLabels = <TBlock>(blocks: readonly TBlock[]): TBlock[] =>
  applyEarlierLabels({ status: "draft", blocks: [] }, blocks);
