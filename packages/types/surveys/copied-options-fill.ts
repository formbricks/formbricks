import {
  type TCopiedOptionsIssue,
  canHaveCopiedOptions,
  copiedOptionsIssue,
  copyOptionsFrom,
  getCopiedOptionsIssues,
  getCopyableOptions,
  getOptionsCopiedFrom,
} from "./copied-options";
import { type TPositionedElement, collectElementPositions, positionedElementKey } from "./element-positions";

/**
 * The copies a write asks the server to write for the caller (ENG-7264), as a plan and a build.
 *
 * A caller sends one line ("copy this question's options") and leaves `choices` out, where it used to
 * write every copied option and its "picked in the source" show-if by hand.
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
 * Whether a question asks the server to write its copies (ENG-7264): it names a source and leaves
 * `choices` out. A question that sends any options, the reserved `other` / `none` alone included, has
 * set them up itself and is stored exactly as sent, as before the server filled copies: filling runs on
 * every write, so it must never re-copy a question a person has since edited.
 */
const asksForCopies = (element: TRecord): boolean => element.choices === undefined;

/**
 * Most options one write may have the server fill in for the caller: copied options here, and the row
 * show-ifs `rowsShownIf` expands to (`matrix-rows-shown-if.ts`), from one shared budget. The fill runs
 * while the body is parsed, before the workspace is authorized, so it is bounded whoever sends it.
 * A ceiling, far past a real questionnaire, that keeps the fill to milliseconds. The byte budget below is
 * reached first: each item is charged at least `FILLED_ITEM_OVERHEAD_BYTES`, so 2 MiB holds about 6,500
 * items at the very most.
 */
export const MAX_SERVER_FILLED_OPTIONS = 10_000;

/**
 * Most bytes of copied options and row show-ifs one write may have the server fill in, counted as the
 * UTF-8 of the JSON it writes. The item count alone does not bound size: each copy repeats its source
 * option's label, and each row show-if repeats the source matrix's element id and the column id, so a
 * long label or id asked for 10,000 times is gigabytes. 2 MiB keeps what the write stores saveable in the
 * editor: a v3 body (`DEFAULT_REQUEST_BODY_LIMIT_BYTES`, 2 MiB) plus this fill plus 1 MiB for what the
 * editor adds stays inside its save cap (`SURVEY_SAVE_MAX_BODY_BYTES`, 5 MiB), which
 * `apps/web/app/api/v3/surveys/server-fill.test.ts` holds. With typical labels and 24-character ids that
 * is about 4,500 copies (a 100-brand list copied into 20 questions is well inside it); it runs while the
 * body is parsed, before authorization (ENG-7264).
 */
export const MAX_SERVER_FILLED_BYTES = 2 * 1024 * 1024;

/**
 * What is left of {@link MAX_SERVER_FILLED_OPTIONS} and {@link MAX_SERVER_FILLED_BYTES} in one write;
 * the fills of one write share both.
 */
export type TServerFillBudget = { remaining: number; remainingBytes: number };

export const createServerFillBudget = (): TServerFillBudget => ({
  remaining: MAX_SERVER_FILLED_OPTIONS,
  remainingBytes: MAX_SERVER_FILLED_BYTES,
});

/**
 * Bytes of one filled item beyond the text it repeats: the "picked in the source" show-if it carries.
 * Sized for the larger of the two literals (a matrix row show-if, about 270 with empty ids), so the byte
 * budget stays an upper bound on what the build writes.
 */
export const FILLED_ITEM_OVERHEAD_BYTES = 320;

/** The byte limit as the error messages say it. */
export const formatFilledBytesLimit = (): string => `${String(MAX_SERVER_FILLED_BYTES / (1024 * 1024))} MiB`;

/** UTF-8 length of a value's JSON, without encoding it: what the fill stores for it. */
export const jsonByteLength = (value: unknown): number => {
  // `JSON.stringify` returns undefined for undefined, though its type says string.
  const json = JSON.stringify(value) as string | undefined;
  if (json === undefined) return 0;
  let bytes = json.length;
  // `bytes` starts at one per UTF-16 unit; add what UTF-8 needs on top. A code point below 0x80 is one
  // byte, below 0x800 two, below 0x10000 three, and above that four (two units, so two more).
  for (let index = 0; index < json.length; index++) {
    const code = json.codePointAt(index) ?? 0;
    if (code > 0xffff) {
      bytes += 2;
      index++;
    } else if (code >= 0x800) bytes += 2;
    else if (code >= 0x80) bytes += 1;
  }
  return bytes;
};

export interface TFillCopiedOptionsSettings {
  /**
   * Whether the question is new in this write. Only new questions are filled: on PATCH and block edits a
   * stored question is taken as sent, so a copy someone deleted is never brought back (ENG-7264).
   */
  isNew?: (elementId: string) => boolean;
  budget?: TServerFillBudget;
  /**
   * Most copies one question may end up with: the v3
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
    (total, option) => total + jsonByteLength(option) + jsonByteLength(option.id),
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

type TPlanTargetResult = { ok: true; filled: TRecord } | { ok: false; issue: TCopiedOptionsIssue };

/** Check one question's requested copies and charge them; nothing is written here. */
const planOneTarget = (target: TPositionedElement, state: TPlanningState): TPlanTargetResult => {
  const { blockIndex, elementIndex, element } = target;
  const sourceId = getOptionsCopiedFrom(element) as string;
  const path = ["blocks", blockIndex, "elements", elementIndex, "optionsCopiedFrom"];
  const lead = `question ${String(elementIndex + 1)} of block ${String(blockIndex + 1)} copies its options from "${sourceId}"`;
  const refuse = (reason: string): TPlanTargetResult => ({
    ok: false,
    issue: copiedOptionsIssue("fill_limit", path, sourceId, reason),
  });

  const count = countOf(state, state.byId.get(sourceId));
  if (count === 0) {
    return {
      ok: false,
      issue: copiedOptionsIssue(
        "no_options",
        path,
        sourceId,
        `${lead}, which has no options with an id to copy yet`
      ),
    };
  }
  // The copies are what a later PATCH echoing this question sends back: past the request's per-array
  // cap, it could not (ENG-7264).
  if (count > state.maxChoicesPerElement) {
    return refuse(
      `${lead}, but that would give it ${String(count)} options and one question may have at most ${String(state.maxChoicesPerElement)}; write some of these options yourself or split the question`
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
  state.budget.remainingBytes -= size + count * (jsonByteLength(sourceId) + FILLED_ITEM_OVERHEAD_BYTES);
  if (state.budget.remainingBytes < 0) {
    return refuse(
      `${lead}, but one write may have the server fill in at most ${formatFilledBytesLimit()} of copied options; write these options yourself or split the change`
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
  const elements = collectElementPositions(blocks);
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
    targets.add(planned.filled);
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
  // Only the fields copying reads: spreading the whole source into every copy's input would enumerate
  // each of its keys once per question that copies it, and this runs before the write is authorized.
  return {
    ...element,
    choices: copyOptionsFrom(
      { id: sourceId, type: String(source.type), choices: source.choices },
      {
        id: String(element.id),
        type: String(element.type),
        optionsCopiedFrom: element.optionsCopiedFrom,
        choices: element.choices,
      },
      { createId }
    ),
  };
};
