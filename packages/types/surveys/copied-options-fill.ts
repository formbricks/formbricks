import {
  RESERVED_OPTION_IDS,
  type TCopiedOptionsIssue,
  canHaveCopiedOptions,
  collectElements,
  copyOptionsFrom,
  getCopiedOptionsIssues,
  getCopyableOptions,
  getOptionsCopiedFrom,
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
 * keeps the fill to milliseconds and a few megabytes.
 */
export const MAX_SERVER_FILLED_OPTIONS = 10_000;

/** What is left of {@link MAX_SERVER_FILLED_OPTIONS} in one write; the fills of one write share it. */
export type TServerFillBudget = { remaining: number };

export const createServerFillBudget = (): TServerFillBudget => ({ remaining: MAX_SERVER_FILLED_OPTIONS });

export interface TFillCopiedOptionsSettings {
  /**
   * Whether the question is new in this write. Only new questions are filled: on PATCH and block edits a
   * stored question is taken as sent, so a copy someone deleted is never brought back (ENG-7264).
   */
  isNew?: (elementId: string) => boolean;
  budget?: TServerFillBudget;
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

const elementKey = (blockIndex: number, elementIndex: number) =>
  `${String(blockIndex)}.${String(elementIndex)}`;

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
  { isNew = () => true, budget = createServerFillBudget() }: TFillCopiedOptionsSettings = {}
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

  const requestedKeys = new Set(requested.map((entry) => elementKey(entry.blockIndex, entry.elementIndex)));
  const linkIssues = getCopiedOptionsIssues(blocks).filter((issue) =>
    requestedKeys.has(elementKey(Number(issue.path[1]), Number(issue.path[3])))
  );
  if (linkIssues.length > 0) return { ok: false, issues: linkIssues };

  const byId = new Map<string, TRecord>();
  for (const { element } of elements) {
    if (typeof element.id === "string" && !byId.has(element.id)) byId.set(element.id, element);
  }
  // How many options each question will have, filled ones included, counted once per question: a
  // source's options are scanned one time however many questions copy from it.
  const counts = new Map<string, number>();
  const countOf = (element: TRecord | undefined): number => {
    if (!element) return 0;
    const known = typeof element.id === "string" ? counts.get(element.id) : undefined;
    if (known !== undefined) return known;
    const count = getCopyableOptions(element).length;
    if (typeof element.id === "string") counts.set(element.id, count);
    return count;
  };
  const targets = new Set<TRecord>();
  for (const { blockIndex, elementIndex, element } of requested) {
    const sourceId = getOptionsCopiedFrom(element) as string;
    const count = countOf(byId.get(sourceId));
    const path = ["blocks", blockIndex, "elements", elementIndex, "optionsCopiedFrom"];
    const lead = `Copied options: question ${String(elementIndex + 1)} of block ${String(blockIndex + 1)} copies its options from "${sourceId}"`;
    if (count === 0) {
      // A question that sends its own (reserved) options is stored as sent, as before copies were
      // filled: there is nothing to add. One that sends none has no options at all.
      if (Array.isArray(element.choices)) {
        counts.set(element.id as string, 0);
        continue;
      }
      return {
        ok: false,
        issues: [
          { kind: "no_options", path, sourceId, message: `${lead}, which has no options to copy yet` },
        ],
      };
    }
    budget.remaining -= count;
    if (budget.remaining < 0) {
      return {
        ok: false,
        issues: [
          {
            kind: "fill_limit",
            path,
            sourceId,
            message: `${lead}, but one write may have the server fill in at most ${String(MAX_SERVER_FILLED_OPTIONS)} options and row show-ifs; write these options yourself or split the change`,
          },
        ],
      };
    }
    counts.set(element.id as string, count);
    targets.add(element);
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
