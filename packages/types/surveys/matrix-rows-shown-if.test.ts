import { describe, expect, test } from "vitest";
import {
  MAX_SERVER_FILLED_CHARS,
  MAX_SERVER_FILLED_OPTIONS,
  createServerFillBudget,
} from "./copied-options-fill";
import { applyMatrixRowsShownIfPlan, planMatrixRowsShownIf } from "./matrix-rows-shown-if";

let sequence = 0;
const createId = () => {
  sequence += 1;
  return `rowshowif${String(sequence).padStart(15, "0")}`;
};

const label = (text: string) => ({ default: text });
const axis = (...ids: string[]) => ids.map((id) => ({ id, label: label(id) }));

const usage = {
  id: "usage",
  type: "matrix",
  headline: label("Which do you use?"),
  rows: axis("acme", "globex", "initech"),
  columns: axis("use", "dont"),
};
const rating = (extra: Record<string, unknown> = {}) => ({
  id: "rating",
  type: "matrix",
  headline: label("Rate the ones you use"),
  rows: axis("acme", "globex"),
  columns: axis("bad", "good"),
  rowsShownIf: { element: "usage", columnId: "use" },
  ...extra,
});
const blockOf = (...elements: unknown[]) => ({ id: "blk", name: "Page", elements });

const expand = (blocks: unknown[], budget = createServerFillBudget()) => {
  const planned = planMatrixRowsShownIf(blocks, { budget });
  return planned.ok ? applyMatrixRowsShownIfPlan(blocks, planned.plans, createId) : planned;
};

const elementAt = (blocks: unknown[], blockIdx: number, elementIdx: number) =>
  (blocks[blockIdx] as { elements: Record<string, unknown>[] }).elements[elementIdx];

describe("rowsShownIf (ENG-7264)", () => {
  test("gives each row a show-if on the same row and the named column of the source, and drops the key", () => {
    const result = expand([blockOf(usage), blockOf(rating())]);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));

    const expanded = elementAt(result.blocks, 1, 0);
    expect(expanded).not.toHaveProperty("rowsShownIf");
    const showIfs = (expanded.rows as { showIf: { id: string; conditions: { id: string }[] } }[]).map(
      (row) => row.showIf
    );
    expect(showIfs[0]).toMatchObject({
      connector: "and",
      conditions: [
        {
          leftOperand: { type: "element", value: "usage", meta: { row: "0", rowId: "acme" } },
          operator: "equals",
          rightOperand: { type: "static", value: "0", columnId: "use" },
        },
      ],
    });
    expect(showIfs[1].conditions[0]).toMatchObject({
      leftOperand: { type: "element", value: "usage", meta: { row: "1", rowId: "globex" } },
    });
    const ids = showIfs.flatMap((showIf) => [
      showIf.id,
      ...showIf.conditions.map((condition) => condition.id),
    ]);
    expect(new Set(ids).size).toBe(4);
  });

  test("leaves blocks without the shorthand as they are", () => {
    const blocks = [blockOf(usage)];
    expect(expand(blocks)).toEqual({ ok: true, blocks });
  });

  test.each([
    [
      "a missing source",
      [blockOf(rating({ rowsShownIf: { element: "nowhere", columnId: "use" } }))],
      "missing_source",
      ["rowsShownIf", "element"],
    ],
    ["a later source", [blockOf(rating()), blockOf(usage)], "later_source", ["rowsShownIf", "element"]],
    [
      "the matrix itself",
      [blockOf(rating({ rowsShownIf: { element: "rating", columnId: "bad" } }))],
      "self_source",
      ["rowsShownIf", "element"],
    ],
    [
      "a source that is no matrix",
      [blockOf({ id: "usage", type: "openText" }, rating())],
      "invalid_reference",
      ["rowsShownIf", "element"],
    ],
    [
      "an unknown column",
      [blockOf(usage, rating({ rowsShownIf: { element: "usage", columnId: "nope" } }))],
      "invalid_reference",
      ["rowsShownIf", "columnId"],
    ],
    [
      "a row the source lacks",
      [blockOf(usage, rating({ rows: axis("acme", "umbrella") }))],
      "invalid_reference",
      ["rows", 1, "id"],
    ],
    [
      "a row with its own showIf",
      [blockOf(usage, rating({ rows: [{ id: "acme", label: label("Acme"), showIf: {} }] }))],
      "invalid_shape",
      ["rows", 0, "showIf"],
    ],
    [
      "a malformed shorthand",
      [blockOf(usage, rating({ rowsShownIf: "usage" }))],
      "invalid_shape",
      ["rowsShownIf"],
    ],
    [
      "a non-matrix target",
      [blockOf(usage, { id: "x", type: "ranking", rowsShownIf: { element: "usage", columnId: "use" } })],
      "invalid_shape",
      ["rowsShownIf"],
    ],
  ])("reports %s at the exact path", (_, blocks, kind, tail) => {
    const result = expand(blocks);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].kind).toBe(kind);
    expect(result.issues[0].path.slice(-tail.length)).toEqual(tail);
  });

  test("points a row at the first source row with its id", () => {
    const source = { ...usage, rows: axis("acme", "globex", "acme") };

    const result = expand([blockOf(source), blockOf(rating())]);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));

    const rows = elementAt(result.blocks, 1, 0).rows as { showIf: { conditions: unknown[] } }[];
    expect(rows[0].showIf.conditions[0]).toMatchObject({
      leftOperand: { meta: { row: "0", rowId: "acme" } },
    });
  });

  test("counts every expanded row against the shared budget as it plans", () => {
    const planned = planMatrixRowsShownIf([blockOf(usage, rating())], {
      budget: { remaining: 1, remainingChars: MAX_SERVER_FILLED_CHARS },
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({
      kind: "fill_limit",
      path: ["blocks", 0, "elements", 1, "rowsShownIf"],
    });
    expect(!planned.ok && planned.issues[0].message).toContain(String(MAX_SERVER_FILLED_OPTIONS));
  });

  test("refuses rows whose show-if text passes the character budget, however few rows they are", () => {
    const planned = planMatrixRowsShownIf([blockOf(usage, rating())], {
      budget: { remaining: MAX_SERVER_FILLED_OPTIONS, remainingChars: 100 },
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit" });
    expect(!planned.ok && planned.issues[0].message).toContain("million characters");
  });

  test("charges the column id its rows repeat as it serializes, escape characters included", () => {
    // 400 U+0001 characters become 2,400 in JSON per row's condition (six per character); charging the
    // raw length would let the rows pass a budget their stored form is past (ENG-7264 security review).
    const controlColumn = "\u0001".repeat(400);
    const source = {
      id: "grid",
      type: "matrix",
      rows: [{ id: "acme" }],
      columns: [{ id: controlColumn }],
    };
    const follows = {
      id: "matrix",
      type: "matrix",
      rows: [{ id: "acme" }],
      columns: [{ id: "good" }],
      rowsShownIf: { element: "grid", columnId: controlColumn },
    };

    const planned = planMatrixRowsShownIf([blockOf(source, follows)], {
      budget: { remaining: MAX_SERVER_FILLED_OPTIONS, remainingChars: 1_000 },
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit" });
  });

  test("charges a source matrix id its rows repeat as it serializes, escape characters included", () => {
    // 400 U+0002 characters become 2,400 in JSON per row's condition; a raw-length charge would pass.
    const controlSourceId = "\u0002".repeat(400);
    const source = {
      id: controlSourceId,
      type: "matrix",
      rows: [{ id: "acme" }],
      columns: [{ id: "use" }],
    };
    const follows = {
      id: "matrix",
      type: "matrix",
      rows: [{ id: "acme" }],
      columns: [{ id: "good" }],
      rowsShownIf: { element: controlSourceId, columnId: "use" },
    };

    const planned = planMatrixRowsShownIf([blockOf(source, follows)], {
      budget: { remaining: MAX_SERVER_FILLED_OPTIONS, remainingChars: 1_500 },
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit" });
  });

  test("charges a row id its show-if repeats as it serializes, escape characters included", () => {
    // 400 U+0003 characters become 2,400 in JSON in the row's show-if; a missing row-id charge would pass.
    const controlRowId = "\u0003".repeat(400);
    const source = {
      id: "grid",
      type: "matrix",
      rows: [{ id: controlRowId }],
      columns: [{ id: "use" }],
    };
    const follows = {
      id: "matrix",
      type: "matrix",
      rows: [{ id: controlRowId }],
      columns: [{ id: "good" }],
      rowsShownIf: { element: "grid", columnId: "use" },
    };

    const planned = planMatrixRowsShownIf([blockOf(source, follows)], {
      budget: { remaining: MAX_SERVER_FILLED_OPTIONS, remainingChars: 1_500 },
    });

    expect(planned.ok).toBe(false);
    expect(!planned.ok && planned.issues[0]).toMatchObject({ kind: "fill_limit" });
  });

  /**
   * Planning reads a source's rows once per source, not once per matrix that names it (the security
   * review of formbricks#10339): a per-target read made the plan cost `targets × source rows` — 20,000
   * targets against 1,000 rows took ~400 MB and 0.7 s synchronously, inside the request parse. `rows`
   * is an accessor here so the reads are counted.
   */
  test("reads a source's rows once however many matrices name it", () => {
    let rowReads = 0;
    const source = {
      id: "usage",
      type: "matrix",
      headline: label("Which do you use?"),
      columns: axis("use"),
      get rows() {
        rowReads += 1;
        return axis("acme", "globex");
      },
    };
    const targets = Array.from({ length: 50 }, (_, index) => ({
      ...rating(),
      id: `rating${String(index)}`,
      rows: axis("acme"),
    }));

    const result = expand([blockOf(source), blockOf(...targets)]);
    expect(result.ok).toBe(true);
    expect(rowReads).toBe(1);
  });

  test("refuses a rows that is not an array", () => {
    const result = expand([blockOf(usage), blockOf({ ...rating(), rows: "acme" })]);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues[0]).toMatchObject({
      kind: "invalid_shape",
      path: ["blocks", 1, "elements", 0, "rowsShownIf"],
    });
  });

  test("refuses a row without an id, and says what it needs instead of 'undefined'", () => {
    const result = expand([blockOf(usage), blockOf({ ...rating(), rows: [{ label: label("Acme") }] })]);

    expect(result.ok).toBe(false);
    const issue = !result.ok ? result.issues[0] : undefined;
    expect(issue).toMatchObject({
      kind: "invalid_reference",
      path: ["blocks", 1, "elements", 0, "rows", 0, "id"],
    });
    expect(issue?.message).toContain("row id");
    expect(issue?.message).not.toContain("undefined");
  });

  test("refuses a matrix with no rows, which has nothing to show by the source's rows", () => {
    const rows = rating();
    const { rows: _rows, ...withoutRows } = rows;

    const result = expand([blockOf(usage), blockOf(withoutRows)]);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues[0]).toMatchObject({
      kind: "invalid_shape",
      path: ["blocks", 1, "elements", 0, "rowsShownIf"],
    });
  });

  test("refuses an unknown key in the shorthand instead of dropping it", () => {
    const result = expand([
      blockOf(usage),
      blockOf({ ...rating(), rowsShownIf: { element: "usage", columId: "use" } }),
    ]);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues[0]).toMatchObject({
      kind: "invalid_shape",
      path: ["blocks", 1, "elements", 0, "rowsShownIf", "columId"],
    });
  });
});
