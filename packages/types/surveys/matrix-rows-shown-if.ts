import {
  FILLED_ITEM_OVERHEAD_BYTES,
  MAX_SERVER_FILLED_OPTIONS,
  type TServerFillBudget,
  formatFilledBytesLimit,
} from "./copied-options-fill";
import type { TConditionGroup } from "./logic";

/**
 * `rowsShownIf`, a write-only shorthand on a matrix (ENG-7264 B): "show each row only if, in that
 * earlier matrix, the same row was answered with this column" ("rate the brands you use", after a
 * "use / don't use" grid). The server expands it into an ordinary row show-if on every row, in the
 * id-plus-position form matrix conditions are stored in (`matrix-conditions.ts`), and drops the key, so
 * nothing new is stored and the runtime, results and API read plain row show-ifs.
 *
 * ```ts
 * rowsShownIf: { element: "<earlier matrix id>", columnId: "<one of its column ids>" }
 * ```
 *
 * "The same row" is the row with the same id: give the follow-up matrix the source's row ids. A matrix
 * with no rows, a key the shorthand doesn't take, a row the source doesn't have, a row that sends its own
 * `showIf`, or a source that isn't above the matrix is refused at the exact path, never expanded halfway.
 * Every row expanded counts against the write's server-fill budget ({@link TServerFillBudget}), which
 * copied options share.
 */

type TRecord = Record<string, unknown>;

export type TRowsShownIfIssue = {
  kind:
    | "missing_source"
    | "self_source"
    | "later_source"
    | "invalid_reference"
    | "invalid_shape"
    | "fill_limit";
  path: (string | number)[];
  sourceId?: string;
  message: string;
};

export type TExpandRowsShownIfResult =
  | { ok: true; blocks: unknown[] }
  | { ok: false; issues: TRowsShownIfIssue[] };

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MATRIX_TYPE = "matrix";

type TPositioned = { blockIndex: number; elementIndex: number; flatIndex: number; element: TRecord };

const positionedElements = (blocks: readonly unknown[]): TPositioned[] => {
  const elements: TPositioned[] = [];
  blocks.forEach((block, blockIndex) => {
    if (!isRecord(block) || !Array.isArray(block.elements)) return;
    block.elements.forEach((element: unknown, elementIndex: number) => {
      if (isRecord(element)) elements.push({ blockIndex, elementIndex, flatIndex: elements.length, element });
    });
  });
  return elements;
};

const idsOf = (list: unknown): string[] =>
  Array.isArray(list)
    ? list.map((item) => (isRecord(item) && typeof item.id === "string" ? item.id : ""))
    : [];

/** One matrix's expansion: its target, the source it reads, and that source's resolved shapes. */
export type TPlan = {
  target: TPositioned;
  sourceId: string;
  columnId: string;
  /** Each source row id at its first position: one lookup per row, not a scan of the source's rows. */
  sourceRows: ReadonlyMap<string, number>;
  columnIndex: number;
};

const firstPositions = (ids: readonly string[]): Map<string, number> => {
  const positions = new Map<string, number>();
  ids.forEach((id, index) => {
    if (!positions.has(id)) positions.set(id, index);
  });
  return positions;
};

/**
 * A source matrix's id lookups, built once per source and shared by every matrix that reads it: the
 * planning cost is the source's size plus each target's own, never the two multiplied. A `rowsShownIf`
 * target may send no rows of its own, so only a per-source cache keeps a body of many targets from
 * costing `targets × source rows` before the workspace is authorized.
 */
type TSourceShape = { rows: ReadonlyMap<string, number>; columns: ReadonlyMap<string, number> };

/** The problem with one matrix's `rowsShownIf`, or the plan to expand it. */
const planOne = (
  target: TPositioned,
  byId: ReadonlyMap<string, TPositioned>,
  shapes: Map<string, TSourceShape>
): { plan: TPlan } | { issue: TRowsShownIfIssue } => {
  const { blockIndex, elementIndex, element } = target;
  const base: (string | number)[] = ["blocks", blockIndex, "elements", elementIndex, "rowsShownIf"];
  const shorthand = element.rowsShownIf;
  const where = `question ${String(elementIndex + 1)} of block ${String(blockIndex + 1)}`;
  if (element.type !== MATRIX_TYPE) {
    return {
      issue: {
        kind: "invalid_shape",
        path: base,
        message: `Only a matrix takes rowsShownIf; ${where} is not one`,
      },
    };
  }
  // A matrix with no rows has nothing to show by the source's rows, and the expansion would replace
  // whatever `rows` held with an empty list, so a typo there would be stored as a valid survey.
  if (!Array.isArray(element.rows) || element.rows.length === 0) {
    return {
      issue: {
        kind: "invalid_shape",
        path: base,
        message: `rowsShownIf shows each row of ${where} by the same row of another matrix, so give it the source's row ids in \`rows\``,
      },
    };
  }
  if (!isRecord(shorthand)) {
    return {
      issue: {
        kind: "invalid_shape",
        path: base,
        message: 'rowsShownIf is { "element": "<earlier matrix id>", "columnId": "<its column id>" }',
      },
    };
  }
  // Nothing downstream sees this key: it is removed before the schema, so an unknown one has to be
  // refused here or a typo like `columId` would be dropped silently.
  const unknownKey = Object.keys(shorthand).find((key) => key !== "element" && key !== "columnId");
  if (unknownKey) {
    return {
      issue: {
        kind: "invalid_shape",
        path: [...base, unknownKey],
        message: `rowsShownIf takes \`element\` and \`columnId\` only; \`${unknownKey}\` is not one of them`,
      },
    };
  }
  if (typeof shorthand.element !== "string" || typeof shorthand.columnId !== "string") {
    return {
      issue: {
        kind: "invalid_shape",
        path: base,
        message: 'rowsShownIf is { "element": "<earlier matrix id>", "columnId": "<its column id>" }',
      },
    };
  }
  const sourceId = shorthand.element;
  const columnId = shorthand.columnId;
  const lead = `The rows of ${where} are shown by "${sourceId}"`;
  const elementPath = [...base, "element"];
  const source = byId.get(sourceId);
  if (!source) {
    return {
      issue: {
        kind: "missing_source",
        path: elementPath,
        sourceId,
        message: `${lead}, which does not exist`,
      },
    };
  }
  if (source.element === element) {
    return {
      issue: {
        kind: "self_source",
        path: elementPath,
        sourceId,
        message: `${lead}, which is the matrix itself`,
      },
    };
  }
  if (source.flatIndex > target.flatIndex) {
    return {
      issue: {
        kind: "later_source",
        path: elementPath,
        sourceId,
        message: `${lead}, which comes after it: a row show-if may only use earlier blocks and questions above it on its block`,
      },
    };
  }
  if (source.element.type !== MATRIX_TYPE) {
    return {
      issue: {
        kind: "invalid_reference",
        path: elementPath,
        sourceId,
        message: `${lead}, which is not a matrix`,
      },
    };
  }
  let shape = shapes.get(sourceId);
  if (!shape) {
    shape = {
      rows: firstPositions(idsOf(source.element.rows)),
      columns: firstPositions(idsOf(source.element.columns)),
    };
    shapes.set(sourceId, shape);
  }
  const columnIndex = shape.columns.get(columnId) ?? -1;
  if (columnIndex === -1) {
    return {
      issue: {
        kind: "invalid_reference",
        path: [...base, "columnId"],
        sourceId,
        message: `${lead}, which has no column "${columnId}"`,
      },
    };
  }
  return {
    plan: { target, sourceId, columnId, sourceRows: shape.rows, columnIndex },
  };
};

/** The rows of one planned matrix, each with its show-if, or the first row that can't take one. */
const expandRows = (
  { target, sourceId, columnId, sourceRows, columnIndex }: TPlan,
  createId: () => string
): { rows: unknown[] } | { issue: TRowsShownIfIssue } => {
  const { blockIndex, elementIndex, element } = target;
  const rows: unknown[] = Array.isArray(element.rows) ? element.rows : [];
  const expanded: unknown[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    const path = ["blocks", blockIndex, "elements", elementIndex, "rows", rowIndex];
    if (!isRecord(row))
      return { issue: { kind: "invalid_shape", path, message: "A matrix row is an object" } };
    if (row.showIf !== undefined) {
      return {
        issue: {
          kind: "invalid_shape",
          path: [...path, "showIf"],
          message: "This row sends its own showIf next to the matrix's rowsShownIf: send one or the other",
        },
      };
    }
    const sourceRow = typeof row.id === "string" ? sourceRows.get(row.id) : undefined;
    if (typeof row.id !== "string") {
      return {
        issue: {
          kind: "invalid_reference",
          path: [...path, "id"],
          sourceId,
          message: `rowsShownIf shows each row of this matrix by the same row of "${sourceId}", and that is the row's id: give every row the source's row id`,
        },
      };
    }
    if (sourceRow === undefined) {
      return {
        issue: {
          kind: "invalid_reference",
          path: [...path, "id"],
          sourceId,
          message: `rowsShownIf shows each row by the same row of "${sourceId}", which has no row "${row.id}": give the rows the source's row ids`,
        },
      };
    }
    const showIf: TConditionGroup = {
      id: createId(),
      connector: "and",
      conditions: [
        {
          id: createId(),
          leftOperand: {
            type: "element",
            value: sourceId,
            meta: { row: String(sourceRow), rowId: row.id },
          },
          operator: "equals",
          rightOperand: { type: "static", value: String(columnIndex), columnId },
        },
      ],
    };
    expanded.push({ ...row, showIf });
  }
  return { rows: expanded };
};

/**
 * What each matrix's `rowsShownIf` will expand to, checked against the shared budget, before any row is
 * built. A caller that also fills copied options checks both plans before either builds (ENG-7264).
 */
export const planMatrixRowsShownIf = (
  blocks: readonly unknown[],
  { budget }: { budget: TServerFillBudget }
): { ok: true; plans: readonly TPlan[] } | { ok: false; issues: TRowsShownIfIssue[] } => {
  const elements = positionedElements(blocks);
  const requested = elements.filter(({ element }) => element.rowsShownIf !== undefined);
  if (requested.length === 0) return { ok: true, plans: [] };

  const byId = new Map<string, TPositioned>();
  for (const entry of elements) {
    const id = entry.element.id;
    if (typeof id === "string" && !byId.has(id)) byId.set(id, entry);
  }

  const plans: TPlan[] = [];
  const shapes = new Map<string, TSourceShape>();
  for (const target of requested) {
    const planned = planOne(target, byId, shapes);
    if ("issue" in planned) return { ok: false, issues: [planned.issue] };
    const rowCount = Array.isArray(target.element.rows) ? target.element.rows.length : 0;
    budget.remaining -= rowCount;
    if (budget.remaining < 0) {
      return {
        ok: false,
        issues: [
          {
            kind: "fill_limit",
            path: ["blocks", target.blockIndex, "elements", target.elementIndex, "rowsShownIf"],
            sourceId: planned.plan.sourceId,
            message: `One write may have the server fill in at most ${String(MAX_SERVER_FILLED_OPTIONS)} options and row show-ifs; write these row show-ifs yourself or split the change`,
          },
        ],
      };
    }
    // Every row's show-if repeats the source matrix's id and the column id, so a long id is amplified
    // once per row (ENG-7264 security review).
    budget.remainingBytes -=
      rowCount * (planned.plan.sourceId.length + planned.plan.columnId.length + FILLED_ITEM_OVERHEAD_BYTES);
    if (budget.remainingBytes < 0) {
      return {
        ok: false,
        issues: [
          {
            kind: "fill_limit",
            path: ["blocks", target.blockIndex, "elements", target.elementIndex, "rowsShownIf"],
            sourceId: planned.plan.sourceId,
            message: `One write may have the server fill in at most ${formatFilledBytesLimit()} of row show-ifs; write these row show-ifs yourself or split the change`,
          },
        ],
      };
    }
    plans.push(planned.plan);
  }
  return { ok: true, plans };
};

const elementKey = (blockIndex: number, elementIndex: number) =>
  `${String(blockIndex)}.${String(elementIndex)}`;

/**
 * Writes one plan's row show-ifs and drops the key. The plan names its targets by position, not by
 * object, so it applies to the same blocks after another fill has replaced some of their elements.
 */
export const applyMatrixRowsShownIfPlan = (
  blocks: readonly unknown[],
  plans: readonly TPlan[],
  createId: () => string
): TExpandRowsShownIfResult => {
  if (plans.length === 0) return { ok: true, blocks: [...blocks] };

  const expandedRows = new Map<string, unknown[]>();
  for (const plan of plans) {
    const result = expandRows(plan, createId);
    if ("issue" in result) return { ok: false, issues: [result.issue] };
    expandedRows.set(elementKey(plan.target.blockIndex, plan.target.elementIndex), result.rows);
  }

  return {
    ok: true,
    blocks: blocks.map((block, blockIndex) => {
      if (!isRecord(block) || !Array.isArray(block.elements)) return block;
      const original: unknown[] = block.elements;
      const next = original.map((element, elementIndex) => {
        if (!isRecord(element)) return element;
        const rows = expandedRows.get(elementKey(blockIndex, elementIndex));
        if (!rows) return element;
        const { rowsShownIf: _expanded, ...rest } = element;
        return { ...rest, rows };
      });
      return next.some((element, index) => element !== original[index])
        ? { ...block, elements: next }
        : block;
    }),
  };
};
