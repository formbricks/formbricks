/**
 * Default question codes and answer codes (ADR 0021, GLOSSARY "Recoding and exports").
 *
 * Pure and Zod-free, like `./codes`, so the editor, every server write path and the backfill can
 * share one definition of "what a survey that has no code yet gets". `code` stays optional in the
 * schema; this is what makes a saved or built survey coded anyway.
 *
 * Rules:
 * - Question code: the next unused `q<n>`, `n` being the highest current or saved `q` number
 *   plus one. Names equal (ignoring case) to a taken name (Embedded Data) or to another
 *   question's Question ID are skipped. Existing codes are never touched, so moving or deleting
 *   questions never renumbers. A CTA gets none.
 * - Answer code: the next number after the highest numeric code already in that list, which is
 *   `1…n` in option order on a fresh list. "Other" and "none" sit last, so they take the next free
 *   number. Choices, picture choices, matrix rows and matrix columns are separate lists. NPS,
 *   rating, CSAT and CES have none. Where the export names a column after the option
 *   (`<code>_<answer>`, see `getDerivedColumnNames` in `./codes`), a number whose column name is another
 *   question's code or an Embedded Data name is skipped, so a filled code never makes a clash.
 * - Field code (Form fields element): `<question code>_<n>`, `n` being the highest number the element's
 *   field codes already hold plus one, so a fresh form reads `q5_1`, `q5_2`, … in field order. A name
 *   another code, Question ID, Embedded Data name or derived column has is skipped.
 * - A duplicated question is an element whose `code` was dropped: it gets the next `q<n>` and its
 *   answer codes stay.
 * - Copied options (ENG-6938, ENG-4024) take their source option's code, always, through every hop. A
 *   fixed option of a question linked by copying takes the next number free in every linked question,
 *   and so does a new option of the source, so a later "Copy again" never brings a clashing code.
 */
import { getDerivedColumnNames } from "./codes";
import { getCopyGroups, getCopyableOptions } from "./copied-options";
import {
  DEFAULT_FIELD_CODE_NUMBER_PATTERN,
  FORM_FIELDS_ELEMENT_TYPE,
  MAX_DEFAULT_FIELD_CODE_NUMBER,
} from "./form-fields";
import { findRootWithCompression } from "./parent-map";

type TRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Element types whose `choices` carry answer codes. */
const CHOICE_ELEMENT_TYPES: ReadonlySet<string> = new Set([
  "multipleChoiceSingle",
  "multipleChoiceMulti",
  "ranking",
  "pictureSelection",
]);

const QUESTION_CODE_PATTERN = /^q(\d+)$/i;
const NUMERIC_CODE_PATTERN = /^\d+$/;

/**
 * The counters follow existing numbers only up to a billion. A hand-typed `99999999999999999` still sits
 * in the used set, so nothing collides with it, but it must not drag a counter past 2^53: there `n + 1`
 * is `n` again, the "next unused" loop never ends, and smaller overflows print as `q1e+29`.
 */
const MAX_COUNTED_NUMBER = 1_000_000_000;
const countedNumber = (digits: string): number => {
  const value = Number(digits);
  return value <= MAX_COUNTED_NUMBER ? value : 0;
};

/** Same numeric spelling as the survey_question_number trigger, including leading zeroes. */
export const questionCodeNumber = (code: unknown): number | undefined => {
  const match = typeof code === "string" && QUESTION_CODE_PATTERN.exec(code);
  return match ? Number(match[1]) : undefined;
};

const forEachElement = (blocks: readonly unknown[], visit: (element: TRecord) => void): void => {
  for (const block of blocks) {
    if (!isRecord(block) || !Array.isArray(block.elements)) continue;
    for (const element of block.elements as unknown[]) {
      if (isRecord(element)) visit(element);
    }
  }
};

/** Maps every element in document order. Blocks and arrays nothing changed in keep their identity. */
const mapElements = <TBlock>(blocks: readonly TBlock[], update: (element: TRecord) => TRecord): TBlock[] => {
  const mapped = blocks.map((block): TBlock => {
    const raw: unknown = block;
    if (!isRecord(raw) || !Array.isArray(raw.elements)) return block;
    const original = raw.elements as unknown[];
    const elements = original.map((element) => (isRecord(element) ? update(element) : element));
    if (elements.every((element, index) => element === original[index])) return block;
    return { ...raw, elements } as TBlock;
  });
  return mapped.every((block, index) => block === blocks[index]) ? (blocks as TBlock[]) : mapped;
};

const alwaysFree = (): boolean => true;

/**
 * Numeric codes already taken or turned down, each pointing at the next candidate. The values only
 * grow (a code is never freed), so path compression keeps every lookup near constant (ENG-7864).
 */
type TCodeParents = Map<number, number>;

/**
 * The answer codes taken across questions linked by copied options (ENG-4024): a fixed option in any
 * of them takes a code none of them uses, so a copy never meets a fixed option with its code.
 */
type TSharedCodes = {
  /** Numeric codes used in the group, existing or filled earlier. */
  usedParents: TCodeParents;
  /**
   * Per column-check map, the candidates already known blocked by either the group's used set or
   * that prefix's rejected set, linked to the next candidate (ENG-7864).
   */
  combinedByRejected: Map<TCodeParents, TCodeParents>;
};

/** The positive integer a code spells in canonical form (`1`, not `01`), or `undefined` for any other code. */
const codeNumber = (code: string): number | undefined => {
  if (!NUMERIC_CODE_PATTERN.test(code)) return undefined;
  const value = Number(code);
  return Number.isSafeInteger(value) && value > 0 && String(value) === code ? value : undefined;
};

const markCodeUsed = (usedParents: TCodeParents, code: number): void => {
  usedParents.set(code, code + 1);
};

/**
 * Lowest integer >= `candidate` that is neither marked in `parents` nor turned down by `isFree`.
 * A number turned down by `isFree` is marked too, so it is tested once across all callers sharing
 * `parents` (ENG-7864).
 */
const nextFreeNumber = (
  candidate: number,
  isFree: (code: string) => boolean,
  parents: TCodeParents
): number => {
  let current = candidate;
  for (;;) {
    const root = findRootWithCompression(parents, current, (node) => !parents.has(node));
    if (isFree(String(root))) return root;
    parents.set(root, root + 1);
    current = root + 1;
  }
};

/**
 * Lowest code >= `start` that is not in `usedParents` and not in the prefix's `rejected` parents.
 * `combined`, when given, caches every blocked candidate for this used/rejected pair, so alternating
 * used and rejected numbers are walked once per pair instead of once per question (ENG-7864).
 */
const nextAvailableCode = (
  start: number,
  isFree: (code: string) => boolean,
  usedParents: TCodeParents,
  rejected: TCodeParents | undefined,
  combined?: TCodeParents
): number => {
  if (!rejected) return nextFreeNumber(start, alwaysFree, usedParents);
  let candidate = combined ? findRootWithCompression(combined, start, (node) => !combined.has(node)) : start;
  for (;;) {
    const afterUsed = nextFreeNumber(candidate, alwaysFree, usedParents);
    const afterRejected = nextFreeNumber(candidate, isFree, rejected);
    const next = Math.max(afterUsed, afterRejected);
    if (next === candidate) return candidate;
    if (combined) combined.set(candidate, next);
    candidate = next;
  }
};

/**
 * Fills one list in a copy group: the lowest number free in every linked question (ENG-6938): a sixth
 * brand gets 6 even when a fixed "None of these" holds 99, and it is still free in both questions
 * (ENG-4024). The group's used numbers are the union of every question's existing and filled codes
 * (collectSharedCodes), held once instead of cloning a set per question (ENG-7864).
 */
const fillSharedOptionCodes = (
  list: unknown[],
  isFree: (code: string) => boolean,
  shared: TSharedCodes,
  rejected: TCodeParents | undefined
): unknown => {
  let combined: TCodeParents | undefined;
  if (rejected) {
    combined = shared.combinedByRejected.get(rejected);
    if (!combined) {
      combined = new Map();
      shared.combinedByRejected.set(rejected, combined);
    }
  }
  // A code synced from a source outside the group (a link getCopyGroups skips) is not in the group's
  // used set, so the list's own codes are checked too, as before ENG-7864. Each retry passes one of them.
  const ownCodes = new Set<number>();
  for (const option of list) {
    if (!isRecord(option) || typeof option.code !== "string") continue;
    const numeric = codeNumber(option.code);
    if (numeric !== undefined) ownCodes.add(numeric);
  }
  let lowest = 1;
  const nextCode = (): string => {
    let chosen = nextAvailableCode(lowest, isFree, shared.usedParents, rejected, combined);
    while (ownCodes.has(chosen)) {
      chosen = nextAvailableCode(chosen + 1, isFree, shared.usedParents, rejected, combined);
    }
    markCodeUsed(shared.usedParents, chosen);
    combined?.set(chosen, chosen + 1);
    lowest = chosen + 1;
    return String(chosen);
  };

  const filled = list.map((option) => {
    if (!isRecord(option) || typeof option.code === "string") return option;
    return { ...option, code: nextCode() };
  });
  return filled.every((option, index) => option === list[index]) ? list : filled;
};

/** Fills one list outside a copy group: the next number after the highest, as before. */
const fillLocalOptionCodes = (
  list: unknown[],
  isFree: (code: string) => boolean,
  rejected: TCodeParents | undefined
): unknown => {
  const usedParents: TCodeParents = new Map();
  let highest = 0;
  for (const option of list) {
    if (!isRecord(option) || typeof option.code !== "string") continue;
    const numeric = codeNumber(option.code);
    if (numeric !== undefined) markCodeUsed(usedParents, numeric);
    if (NUMERIC_CODE_PATTERN.test(option.code)) highest = Math.max(highest, countedNumber(option.code));
  }

  const nextCode = (): string => {
    const chosen = nextAvailableCode(highest + 1, isFree, usedParents, rejected);
    markCodeUsed(usedParents, chosen);
    highest = chosen;
    return String(chosen);
  };

  const filled = list.map((option) => {
    if (!isRecord(option) || typeof option.code === "string") return option;
    return { ...option, code: nextCode() };
  });
  return filled.every((option, index) => option === list[index]) ? list : filled;
};

/**
 * Fills `code` on the options of one list in order; returns the same array when nothing is missing.
 * `isFree` turns down a number that is unused in the list but would clash elsewhere.
 */
const fillOptionCodes = (
  options: unknown,
  isFree: (code: string) => boolean,
  shared: TSharedCodes | undefined,
  rejected: TCodeParents | undefined
): unknown => {
  if (!Array.isArray(options)) return options;
  const list = options as unknown[];
  return shared
    ? fillSharedOptionCodes(list, isFree, shared, rejected)
    : fillLocalOptionCodes(list, isFree, rejected);
};

/** The codes of every choice of the questions in each copy group, before anything is filled. */
const collectSharedCodes = (
  blocks: readonly unknown[],
  groups: ReadonlyMap<string, string>
): Map<string, TSharedCodes> => {
  const shared = new Map<string, TSharedCodes>();
  forEachElement(blocks, (element) => {
    const group = typeof element.id === "string" ? groups.get(element.id) : undefined;
    if (group === undefined || !Array.isArray(element.choices)) return;
    let entry = shared.get(group);
    if (!entry) {
      entry = { usedParents: new Map(), combinedByRejected: new Map() };
      shared.set(group, entry);
    }
    for (const option of element.choices as unknown[]) {
      if (!isRecord(option) || typeof option.code !== "string") continue;
      const numeric = codeNumber(option.code);
      if (numeric !== undefined) markCodeUsed(entry.usedParents, numeric);
    }
  });
  return shared;
};

type TSourceOptionCodes = {
  copyableIds: Set<string>;
  codeById: Map<string, string>;
};

const indexSourceOptionCodes = (source: TRecord): TSourceOptionCodes => {
  const copyableIds = new Set(getCopyableOptions(source).map((option) => option.id));
  const codeById = new Map<string, string>();
  for (const option of source.choices as unknown[]) {
    if (isRecord(option) && typeof option.id === "string" && typeof option.code === "string") {
      codeById.set(option.id, option.code);
    }
  }
  return { copyableIds, codeById };
};

/**
 * Copied options keep their source's code (ENG-4024): each copy of `element` takes the code its
 * source option has, overwriting what the copy held, so a code is read-only in the target. `sources`
 * holds the questions already filled, so a chain (Q1 → Q2 → Q3) carries Q1's codes all the way.
 * A source's ids and codes are indexed once however many questions copy from it (ENG-7864).
 */
const withSourceCodes = (
  element: TRecord,
  sources: ReadonlyMap<string, TRecord>,
  sourceCodesById: Map<string, TSourceOptionCodes>
): TRecord => {
  const sourceId = element.optionsCopiedFrom;
  if (typeof sourceId !== "string") return element;
  const source = sources.get(sourceId);
  if (!source || !Array.isArray(element.choices) || !Array.isArray(source.choices)) return element;

  let sourceCodes = sourceCodesById.get(sourceId);
  if (!sourceCodes) {
    sourceCodes = indexSourceOptionCodes(source);
    sourceCodesById.set(sourceId, sourceCodes);
  }

  const list = element.choices as unknown[];
  const synced = list.map((option) => {
    if (!isRecord(option) || typeof option.id !== "string" || !sourceCodes.copyableIds.has(option.id)) {
      return option;
    }
    const code = sourceCodes.codeById.get(option.id);
    return code === undefined || option.code === code ? option : { ...option, code };
  });
  return synced.every((option, index) => option === list[index]) ? element : { ...element, choices: synced };
};

/** The option list whose codes the export puts into column names (`<code>_<answer>`), if any. */
const columnNamingList = (element: TRecord): string | null => {
  if (element.type === "matrix") return "rows";
  if (element.type === "multipleChoiceMulti" || element.type === "ranking") return "choices";
  return element.type === "pictureSelection" && element.allowMulti === true ? "choices" : null;
};

const rejectedFor = (prefix: string, rejectedByPrefix: Map<string, TCodeParents>): TCodeParents => {
  let rejected = rejectedByPrefix.get(prefix);
  if (!rejected) {
    rejected = new Map();
    rejectedByPrefix.set(prefix, rejected);
  }
  return rejected;
};

const fillAnswerCodes = (
  element: TRecord,
  questionCode: string,
  takenNames: ReadonlySet<string>,
  sharedChoiceCodes: TSharedCodes | undefined,
  rejectedByPrefix: Map<string, TCodeParents>
): TRecord => {
  let keys: string[] = [];
  if (element.type === "matrix") keys = ["rows", "columns"];
  else if (CHOICE_ELEMENT_TYPES.has(String(element.type))) keys = ["choices"];

  const namingList = columnNamingList(element);
  const prefix = `${questionCode.toLowerCase()}_`;
  const isColumnNameFree = (code: string): boolean =>
    !takenNames.has(`${prefix}${code}`) && !takenNames.has(`${prefix}${code}_text`);

  let result = element;
  for (const key of keys) {
    const isNamingList = key === namingList;
    const filled = fillOptionCodes(
      element[key],
      isNamingList ? isColumnNameFree : alwaysFree,
      key === "choices" ? sharedChoiceCodes : undefined,
      isNamingList ? rejectedFor(prefix, rejectedByPrefix) : undefined
    );
    if (filled !== element[key]) result = { ...result, [key]: filled };
  }
  return result;
};

const fieldRecords = (element: TRecord): TRecord[] =>
  element.type === FORM_FIELDS_ELEMENT_TYPE && Array.isArray(element.fields)
    ? (element.fields as unknown[]).filter(isRecord)
    : [];

/** Fills `code` on the form fields that have none, in order; the same element when nothing is missing. */
const fillFieldCodes = (
  element: TRecord,
  questionCode: string,
  isFree: (name: string) => boolean,
  take: (name: string) => void
): TRecord => {
  const fields = fieldRecords(element);
  if (fields.every((field) => typeof field.code === "string")) return element;

  const prefix = `${questionCode}_`;
  let highest = 0;
  for (const field of fields) {
    if (typeof field.code !== "string" || !field.code.startsWith(prefix)) continue;
    const position = field.code.slice(prefix.length);
    if (DEFAULT_FIELD_CODE_NUMBER_PATTERN.test(position)) highest = Math.max(highest, Number(position));
  }

  // Past the largest default number it starts over at 1, once: with every one taken it counts on instead.
  let startedOver = false;
  const nextNumber = (current: number): number => {
    if (current !== MAX_DEFAULT_FIELD_CODE_NUMBER || startedOver) return current + 1;
    startedOver = true;
    return 1;
  };

  const filled = (element.fields as unknown[]).map((field) => {
    if (!isRecord(field) || typeof field.code === "string") return field;
    do highest = nextNumber(highest);
    while (!isFree(`${prefix}${String(highest)}`.toLowerCase()));
    const code = `${prefix}${String(highest)}`;
    take(code.toLowerCase());
    return { ...field, code };
  });
  return { ...element, fields: filled };
};

export type TQuestionCodeHistory = { status: string; highestQuestionNumber?: number };

/**
 * Returns `blocks` with every missing question code and answer code filled. Nothing is mutated;
 * blocks and elements that needed nothing keep their identity.
 *
 * @param stored Published surveys reserve numbers through their saved maximum, including deletions.
 * @param takenNames Embedded Data names (hidden fields, variables, Embedded Data rows) a question
 *   code must not equal. Compared ignoring case.
 */
export const fillMissingCodes = <TBlock>(
  blocks: readonly TBlock[],
  takenNames: readonly string[],
  stored?: TQuestionCodeHistory
): TBlock[] => {
  const takenCodes = new Set(takenNames.map((name) => name.toLowerCase()));
  const idCounts = new Map<string, number>();
  const highestQuestionNumber = stored?.status === "draft" ? 0 : (stored?.highestQuestionNumber ?? 0);
  let highest =
    Number.isInteger(highestQuestionNumber) &&
    highestQuestionNumber > 0 &&
    highestQuestionNumber <= MAX_COUNTED_NUMBER
      ? highestQuestionNumber
      : 0;

  forEachElement(blocks, (element) => {
    if (typeof element.id === "string") {
      const key = element.id.toLowerCase();
      idCounts.set(key, (idCounts.get(key) ?? 0) + 1);
    }
    for (const field of fieldRecords(element)) {
      if (typeof field.code === "string") takenCodes.add(field.code.toLowerCase());
    }
    if (typeof element.code !== "string") return;
    takenCodes.add(element.code.toLowerCase());
    const number = questionCodeNumber(element.code);
    if (number !== undefined && number <= MAX_COUNTED_NUMBER) highest = Math.max(highest, number);
  });

  const nextQuestionCode = (ownId: unknown): string => {
    const ownKey = typeof ownId === "string" ? ownId.toLowerCase() : undefined;
    const isFree = (candidate: string): boolean =>
      !takenCodes.has(candidate) && (idCounts.get(candidate) ?? 0) <= (candidate === ownKey ? 1 : 0);
    let candidate = `q${++highest}`;
    while (!isFree(candidate)) candidate = `q${++highest}`;
    takenCodes.add(candidate);
    return candidate;
  };

  const copyGroups = getCopyGroups(blocks);
  const sharedCodes = collectSharedCodes(blocks, copyGroups);
  const filledById = new Map<string, TRecord>();
  const sourceCodesById = new Map<string, TSourceOptionCodes>();
  const rejectedByPrefix = new Map<string, TCodeParents>();

  const isFieldCodeFree = (name: string): boolean => !takenCodes.has(name) && !idCounts.has(name);

  const coded = mapElements(blocks, (element) => {
    if (element.type === "cta") return element;
    const code = typeof element.code === "string" ? element.code : nextQuestionCode(element.id);
    const group = typeof element.id === "string" ? copyGroups.get(element.id) : undefined;
    const synced = withSourceCodes(element, filledById, sourceCodesById);
    const filled = fillAnswerCodes(
      synced,
      code,
      takenCodes,
      group === undefined ? undefined : sharedCodes.get(group),
      rejectedByPrefix
    );
    const result = filled.code === code ? filled : { ...filled, code };
    if (typeof element.id === "string" && !filledById.has(element.id)) filledById.set(element.id, result);
    return result;
  });

  // Last, once every question and answer code is known: a field code steps around all of them.
  const fieldsWithoutCode: TRecord[] = [];
  forEachElement(coded, (element) => {
    fieldsWithoutCode.push(...fieldRecords(element).filter((field) => typeof field.code !== "string"));
  });
  if (fieldsWithoutCode.length === 0) return coded;
  forEachElement(coded, (element) => {
    if (typeof element.code !== "string") return;
    for (const name of getDerivedColumnNames(element, element.code)) takenCodes.add(name.toLowerCase());
  });
  return mapElements(coded, (element) =>
    typeof element.code === "string"
      ? fillFieldCodes(element, element.code, isFieldCodeFree, (name) => takenCodes.add(name))
      : element
  );
};

const carryOptionCodes = (stored: unknown, next: unknown): unknown => {
  if (!Array.isArray(next) || !Array.isArray(stored)) return next;
  const nextList = next as unknown[];
  const codeById = new Map<string, string>();
  for (const option of stored as unknown[]) {
    if (isRecord(option) && typeof option.id === "string" && typeof option.code === "string") {
      codeById.set(option.id, option.code);
    }
  }
  const carried = nextList.map((option) => {
    if (!isRecord(option) || typeof option.code === "string" || typeof option.id !== "string") return option;
    const code = codeById.get(option.id);
    if (code === undefined) return option;
    return { ...option, code };
  });
  return carried.every((option, index) => option === nextList[index]) ? nextList : carried;
};

/**
 * For writes that replace a whole block (v3 block `update`): copies the stored `code` onto every
 * element, option, row, column and form field of `nextBlocks` that arrives without one, matching by id rather
 * than position. A code the caller sent is kept. Run it before `fillMissingCodes`, so a replaced
 * block keeps its codes instead of being renumbered.
 */
export const carryOverCodes = <TBlock>(
  storedBlocks: readonly unknown[],
  nextBlocks: readonly TBlock[]
): TBlock[] => {
  const stored = new Map<string, TRecord>();
  forEachElement(storedBlocks, (element) => {
    if (typeof element.id === "string") stored.set(element.id, element);
  });

  return mapElements(nextBlocks, (element) => {
    const previous = typeof element.id === "string" ? stored.get(element.id) : undefined;
    if (!previous) return element;

    let carried = element;
    if (typeof element.code !== "string" && typeof previous.code === "string" && element.type !== "cta") {
      carried = { ...carried, code: previous.code };
    }
    for (const key of ["choices", "rows", "columns", "fields"]) {
      const options = carryOptionCodes(previous[key], element[key]);
      if (options !== element[key]) carried = { ...carried, [key]: options };
    }
    return carried;
  });
};
