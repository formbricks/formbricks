import {
  RESERVED_OPTION_IDS,
  type TCopiedOptionsIssue,
  type TPositioned,
  canHaveCopiedOptions,
  collectElements,
  copyOptionsFrom,
  getCopiedOptionsIssues,
  getCopyableOptions,
  getOptionsCopiedFrom,
  positionedElementKey,
} from "./copied-options";

/**
 * The copies a write asks the server to write for the caller (ENG-7264), as a plan and a build.
 *
 * A caller sends one line ("copy this question's options") where it used to write every copied option
 * and its "picked in the source" show-if by hand. The reserved `other` / `none` it did send stay, after
 * the copies, as on a copy made in the editor.
 *
 * Plan first ({@link planRequestedCopiedOptions}), build after ({@link applyCopiedOptionsPlan}): a
 * write that also fills `rowsShownIf` checks both plans against the one budget in
 * {@link TServerFillBudget} before either builds, so nothing is built that is then refused.
 *
 * Kept apart from `copied-options.ts` (the copying itself, which the editor and the codes share) so each
 * file holds one responsibility and stays inside the size the coding standards set.
 */

type TRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a question asks the server to write its copies (ENG-7264): it names a source but sends no
 * option of its own beyond the reserved `other` / `none`. A question that sends any other option has
 * set its options up already, by hand or by an earlier write, and is left exactly as sent: filling
 * runs on every write, so it must never re-copy a question a person has since edited.
 */
const asksForCopies = (element: TRecord): boolean => {
  if (element.choices === undefined) return true;
  if (!Array.isArray(element.choices)) return false;
  return element.choices.every(
    (option) => isRecord(option) && typeof option.id === "string" && RESERVED_OPTION_IDS.has(option.id)
  );
};

/**
 * Most options one write may have the server fill in for the caller: copied options here, and the row
 * show-ifs `rowsShownIf` expands to (`matrix-rows-shown-if.ts`), from one shared budget. The fill runs
 * while the body is parsed, before the workspace is authorized, so it is bounded whoever sends it.
 * 10,000 is far past a real questionnaire (a 500-brand list copied into 20 follow-up questions) and
 * keeps the fill to milliseconds.
 */
export const MAX_SERVER_FILLED_OPTIONS = 10_000;

/**
 * Most copied option text and row show-if text one write may have the server fill in, counted in
 * characters of the serialized JSON it repeats. The item count alone does not bound memory: each copy
 * repeats its source option's label, and each row show-if repeats the source matrix's element id and the
 * column id. A 2 MiB body can carry one very long label or id and then ask for 10,000 repeats of it,
 * which without this bound is gigabytes. Eight million characters is far past a real questionnaire (a
 * 500-option list copied into 20 questions is under 3 million) and, at up to four bytes per UTF-8
 * character plus the objects around them, keeps one authenticated write to a few tens of megabytes; it
 * runs while the body is parsed, before authorization (ENG-7264).
 */
export const MAX_SERVER_FILLED_CHARS = 8_000_000;

/**
 * What is left of {@link MAX_SERVER_FILLED_OPTIONS} and {@link MAX_SERVER_FILLED_CHARS} in one write;
 * the fills of one write share both.
 */
export type TServerFillBudget = { remaining: number; remainingChars: number };

export const createServerFillBudget = (): TServerFillBudget => ({
  remaining: MAX_SERVER_FILLED_OPTIONS,
  remainingChars: MAX_SERVER_FILLED_CHARS,
});

/**
 * Characters of one filled item beyond the text it repeats: the "picked in the source" show-if it
 * carries. Sized for the larger of the two literals (a matrix row show-if, about 270 with empty ids), so
 * the character budget stays an upper bound on what the build writes.
 */
export const FILLED_ITEM_OVERHEAD_CHARS = 320;

/** The character limit as the error messages say it: whole millions. */
export const formatFilledCharsLimit = (): string => `${String(MAX_SERVER_FILLED_CHARS / 1_000_000)} million`;

export interface TFillCopiedOptionsSettings {
  /**
   * Whether the question is new in this write. Only new questions are filled: on PATCH and block edits a
   * stored question is taken as sent, so a copy someone deleted is never brought back (ENG-7264).
   */
  isNew?: (elementId: string) => boolean;
  budget?: TServerFillBudget;
  /**
   * Most options one question may end up with, copies and its own fixed options together: the v3
   * request's per-array cap (`V3_REQUEST_ARRAY_MAX_ITEMS` in `apps/web/app/api/v3/lib/array-budget.ts`),
   * so a filled question can still be sent back in a later PATCH that echoes it.
   */
  maxChoicesPerElement: number;
}

/**
 * What one write asks the server to copy, already checked against the budget, before any option is
 * written. Kept apart from {@link applyCopiedOptionsPlan} so a caller that also fills `rowsShownIf`
 * can check both plans against the shared budget before either builds (ENG-7264).
 */
export type TCopiedOptionsPlan = { targets: ReadonlySet<TRecord> };

export type TPlanCopiedOptionsResult =
  | { ok: true; plan: TCopiedOptionsPlan }
  | { ok: false; issues: TCopiedOptionsIssue[] };

/** What planning reads and charges: the write's budget, and the counts and sizes settled so far. */
type TPlanningState = {
  byId: ReadonlyMap<string, TRecord>;
  counts: Map<string, number>;
  sizes: Map<string, number>;
  budget: TServerFillBudget;
  maxChoicesPerElement: number;
};

/**
 * How many options a question will have, filled ones included, counted once per question: a source is
 * scanned one time however many questions copy from it.
 */
const countOf = (state: TPlanningState, element: TRecord | undefined): number => {
  if (!element) return 0;
  const known = typeof element.id === "string" ? state.counts.get(element.id) : undefined;
  if (known !== undefined) return known;
  const count = getCopyableOptions(element).length;
  if (typeof element.id === "string") state.counts.set(element.id, count);
  return count;
};

/** The serialized size of a question's copyable options, the text each copy repeats; cached the same way. */
const sizeOf = (state: TPlanningState, element: TRecord | undefined): number => {
  if (!element) return 0;
  const known = typeof element.id === "string" ? state.sizes.get(element.id) : undefined;
  if (known !== undefined) return known;
  // Each copy repeats the option in its show-if too, which names its id a second time: charge that
  // copy of the id as it serializes, so a long or escape-heavy option id cannot ride in uncharged.
  const size = getCopyableOptions(element).reduce(
    (total, option) => total + JSON.stringify(option).length + JSON.stringify(option.id).length,
    0
  );
  if (typeof element.id === "string") state.sizes.set(element.id, size);
  return size;
};

/**
 * Records what a filled question now holds. A duplicate id is refused later; here the build resolves it
 * to the first element with that id (`applyCopiedOptionsPlan` keeps the first in `seen`), so only that
 * element's fill may say what the id holds (ENG-7264 security review).
 */
const settle = (state: TPlanningState, element: TRecord, count: number, size: number): void => {
  const id = element.id as string;
  if (state.byId.get(id) !== element) return;
  state.counts.set(id, count);
  state.sizes.set(id, size);
};

type TPlanTargetResult = { ok: true; filled?: TRecord } | { ok: false; issue: TCopiedOptionsIssue };

/** Check one question's requested copies and charge them; nothing is written here. */
const planOneTarget = (target: TPositioned, state: TPlanningState): TPlanTargetResult => {
  const { blockIndex, elementIndex, element } = target;
  const sourceId = getOptionsCopiedFrom(element) as string;
  const path = ["blocks", blockIndex, "elements", elementIndex, "optionsCopiedFrom"];
  const lead = `Copied options: question ${String(elementIndex + 1)} of block ${String(blockIndex + 1)} copies its options from "${sourceId}"`;
  const refuse = (message: string): TPlanTargetResult => ({
    ok: false,
    issue: { kind: "fill_limit", path, sourceId, message },
  });

  const count = countOf(state, state.byId.get(sourceId));
  if (count === 0) {
    // A question that sends its own (reserved) options is stored as sent, as before copies were filled:
    // there is nothing to add. One that sends none has no options at all.
    if (!Array.isArray(element.choices)) {
      return {
        ok: false,
        issue: { kind: "no_options", path, sourceId, message: `${lead}, which has no options to copy yet` },
      };
    }
    settle(state, element, 0, 0);
    return { ok: true };
  }
  // The copies and the question's own (reserved) options together are what a later PATCH echoing this
  // question sends back: past the request's per-array cap, it could not (ENG-7264).
  const fixedCount = Array.isArray(element.choices) ? element.choices.length : 0;
  if (count + fixedCount > state.maxChoicesPerElement) {
    return refuse(
      `${lead}, but that would give it ${String(count + fixedCount)} options and one question may have at most ${String(state.maxChoicesPerElement)}; write some of these options yourself or split the question`
    );
  }
  state.budget.remaining -= count;
  if (state.budget.remaining < 0) {
    return refuse(
      `${lead}, but one write may have the server fill in at most ${String(MAX_SERVER_FILLED_OPTIONS)} options and row show-ifs; write these options yourself or split the change`
    );
  }
  // Each copy repeats the source's option text and the source's id (in its "picked in the source"
  // show-if), so a long or escape-heavy id or label is amplified once per copy.
  const size = sizeOf(state, state.byId.get(sourceId));
  state.budget.remainingChars -=
    size + count * (JSON.stringify(sourceId).length + FILLED_ITEM_OVERHEAD_CHARS);
  if (state.budget.remainingChars < 0) {
    return refuse(
      `${lead}, but one write may have the server fill in at most ${formatFilledCharsLimit()} characters of copied options; write these options yourself or split the change`
    );
  }
  // The filled question's options are the source's content (a copy carries it, not the source's own
  // show-if), so a question copying from it costs the same content again.
  settle(state, element, count, size);
  return { ok: true, filled: element };
};

/**
 * Whether each new question that asks for copies can have them, and what that costs. Checks every
 * requested link (the `getCopiedOptionsIssues` problems, and a source with nothing to copy) and charges
 * the shared budget, before any option is written. A problem comes back as an issue at the question's
 * `optionsCopiedFrom`, where the caller can act on it, instead of the schema's "choices: expected array"
 * at a list it chose not to send. The sources' options must already have ids: run after the write path
 * has minted the missing ones.
 */
export const planRequestedCopiedOptions = (
  blocks: readonly unknown[],
  { isNew = () => true, budget = createServerFillBudget(), maxChoicesPerElement }: TFillCopiedOptionsSettings
): TPlanCopiedOptionsResult => {
  const elements = collectElements(blocks);
  const requested = elements.filter(
    ({ element }) =>
      typeof element.id === "string" &&
      typeof element.type === "string" &&
      canHaveCopiedOptions(element.type) &&
      getOptionsCopiedFrom(element) !== undefined &&
      isNew(element.id) &&
      asksForCopies(element)
  );
  if (requested.length === 0) return { ok: true, plan: { targets: new Set() } };

  const requestedKeys = new Set(
    requested.map((entry) => positionedElementKey(entry.blockIndex, entry.elementIndex))
  );
  const linkIssues = getCopiedOptionsIssues(blocks).filter((issue) =>
    requestedKeys.has(positionedElementKey(Number(issue.path[1]), Number(issue.path[3])))
  );
  if (linkIssues.length > 0) return { ok: false, issues: linkIssues };

  const byId = new Map<string, TRecord>();
  for (const { element } of elements) {
    if (typeof element.id === "string" && !byId.has(element.id)) byId.set(element.id, element);
  }
  const state: TPlanningState = {
    byId,
    counts: new Map(),
    sizes: new Map(),
    budget,
    maxChoicesPerElement,
  };
  const targets = new Set<TRecord>();
  for (const target of requested) {
    const planned = planOneTarget(target, state);
    if (!planned.ok) return { ok: false, issues: [planned.issue] };
    if (planned.filled) targets.add(planned.filled);
  }

  return { ok: true, plan: { targets } };
};

/**
 * Writes one plan's copies, in document order, so a question copying from a copy gets the filled
 * options. Requires the blocks the plan was made from: a plan names its targets by object.
 */
export const applyCopiedOptionsPlan = (
  blocks: readonly unknown[],
  { targets }: TCopiedOptionsPlan,
  createId: () => string
): unknown[] => {
  if (targets.size === 0) return [...blocks];
  const seen = new Map<string, TRecord>();
  return blocks.map((block) => {
    if (!isRecord(block) || !Array.isArray(block.elements)) return block;
    const original: unknown[] = block.elements;
    const next = original.map((element) => {
      if (!isRecord(element)) return element;
      const filled = targets.has(element) ? fillOne(element, seen, createId) : element;
      if (typeof filled.id === "string" && !seen.has(filled.id)) seen.set(filled.id, filled);
      return filled;
    });
    return next.some((element, index) => element !== original[index]) ? { ...block, elements: next } : block;
  });
};

/** One requested copy, its link already checked: the source exists above it and is compatible. */
const fillOne = (element: TRecord, seen: ReadonlyMap<string, TRecord>, createId: () => string): TRecord => {
  const sourceId = getOptionsCopiedFrom(element) as string;
  const source = seen.get(sourceId) as TRecord;
  return {
    ...element,
    choices: copyOptionsFrom(
      { ...source, id: sourceId, type: String(source.type) },
      { ...element, id: String(element.id), type: String(element.type) },
      { createId }
    ),
  };
};
