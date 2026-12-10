import { describe, expect, test } from "vitest";
import { fillMissingBlockIds, fillMissingSurveyDocumentIds } from "./generated-ids";

/** The value at a dotted `path` (`""` is the value itself), read without typing the whole document. */
const at = (value: unknown, path: string): unknown =>
  path
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value);

/** The `id` of the object at `path`. */
const idAt = (value: unknown, path: string): unknown => (at(value, path) as { id?: unknown } | undefined)?.id;

const counter = () => {
  let next = 0;
  return () => `gen${String(++next)}`;
};

const blockWithoutIds = () => ({
  name: "Page",
  showIf: { connector: "and", conditions: [] },
  elements: [
    {
      type: "multipleChoiceMulti",
      showIf: {
        connector: "or",
        conditions: [
          { leftOperand: { type: "element", value: "q0" }, operator: "isSubmitted" },
          {
            connector: "and",
            conditions: [{ leftOperand: { type: "element", value: "q0" }, operator: "isSkipped" }],
          },
        ],
      },
      choices: [
        { label: { "en-US": "A" } },
        { label: { "en-US": "B" }, showIf: { connector: "and", conditions: [] } },
      ],
      validation: { logic: "and", rules: [{ type: "minSelections", params: { min: 1 } }] },
    },
    { type: "matrix", rows: [{ label: { "en-US": "Row" } }], columns: [{ label: { "en-US": "Col" } }] },
  ],
  logic: [
    {
      conditions: {
        connector: "and",
        conditions: [{ leftOperand: { type: "element", value: "q0" }, operator: "isSubmitted" }],
      },
      actions: [{ objective: "markLowQuality" }],
    },
  ],
});

describe("fillMissingBlockIds", () => {
  test("`new` mints every missing id in a block, however deep", () => {
    const filled = fillMissingBlockIds(blockWithoutIds(), "new", counter());

    expect(idAt(filled, "")).toBeDefined();
    expect(idAt(filled, "showIf")).toBeDefined();
    const choiceElement = at(filled, "elements.0");
    const matrix = at(filled, "elements.1");
    expect(idAt(choiceElement, "")).toBeDefined();
    expect(idAt(choiceElement, "showIf")).toBeDefined();
    expect(idAt(choiceElement, "showIf.conditions.0")).toBeDefined();
    expect(idAt(choiceElement, "showIf.conditions.1")).toBeDefined();
    expect(idAt(choiceElement, "showIf.conditions.1.conditions.0")).toBeDefined();
    expect(idAt(choiceElement, "choices.0")).toEqual(expect.any(String));
    expect(idAt(choiceElement, "choices.1.showIf")).toBeDefined();
    expect(idAt(choiceElement, "validation.rules.0")).toBeDefined();
    expect(idAt(matrix, "")).toBeDefined();
    expect(idAt(matrix, "rows.0")).toBeDefined();
    expect(idAt(matrix, "columns.0")).toBeDefined();
    expect(idAt(filled, "logic.0")).toBeDefined();
    expect(idAt(filled, "logic.0.conditions")).toBeDefined();
    expect(idAt(filled, "logic.0.conditions.conditions.0")).toBeDefined();
    expect(idAt(filled, "logic.0.actions.0")).toBeDefined();

    // Every minted id is distinct.
    const ids = JSON.stringify(filled).match(/"id":"(gen\d+)"/g) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("`existing` mints only ids nothing stored is keyed by", () => {
    const filled = fillMissingBlockIds(blockWithoutIds(), "existing", counter());

    // Stored data is keyed by block ids too (not-shown record, response filters, start-at links).
    expect(idAt(filled, "")).toBeUndefined();
    expect(idAt(filled, "logic.0")).toBeDefined();
    expect(idAt(filled, "logic.0.actions.0")).toBeDefined();
    expect(idAt(filled, "elements.0.showIf")).toBeDefined();
    expect(idAt(filled, "elements.0.validation.rules.0")).toBeDefined();
    // Answers are keyed by these: a missing one stays missing and fails validation.
    expect(idAt(filled, "elements.0")).toBeUndefined();
    expect(idAt(filled, "elements.0.choices.0")).toBeUndefined();
    expect(idAt(filled, "elements.1.rows.0")).toBeUndefined();
    expect(idAt(filled, "elements.1.columns.0")).toBeUndefined();
  });

  test("keeps every id the caller sent and is idempotent", () => {
    const once = fillMissingBlockIds(blockWithoutIds(), "new", counter());
    const twice = fillMissingBlockIds(once, "new", () => "never");

    expect(twice).toEqual(once);
    expect(JSON.stringify(twice)).not.toContain("never");
  });

  test("leaves non-object entries for the schema to report", () => {
    const filled = fillMissingBlockIds({ name: "x", elements: [null, "q"], logic: [42] }, "new", counter());

    expect(filled).toMatchObject({ elements: [null, "q"], logic: [42] });
  });
});

describe("fillMissingSurveyDocumentIds", () => {
  test("`new` fills endings, variables and start rules too", () => {
    const filled = fillMissingSurveyDocumentIds(
      {
        blocks: [blockWithoutIds()],
        endings: [{ type: "endScreen" }],
        variables: [{ name: "score", type: "number", value: 0 }],
        startLogic: [
          { conditions: { connector: "and", conditions: [] }, actions: [{ objective: "jumpToBlock" }] },
        ],
      },
      "new",
      counter()
    );

    expect(idAt(filled, "endings.0")).toBeDefined();
    expect(idAt(filled, "variables.0")).toBeDefined();
    expect(idAt(filled, "startLogic.0")).toBeDefined();
    expect(idAt(filled, "startLogic.0.conditions")).toBeDefined();
    expect(idAt(filled, "startLogic.0.actions.0")).toBeDefined();
  });

  test("`existing` leaves endings and variables alone and adds no key the caller did not send", () => {
    const filled = fillMissingSurveyDocumentIds(
      { endings: [{ type: "endScreen" }], variables: [{ name: "score", type: "number", value: 0 }] },
      "existing",
      counter()
    );

    expect(idAt(filled, "endings.0")).toBeUndefined();
    expect(idAt(filled, "variables.0")).toBeUndefined();
    expect(fillMissingSurveyDocumentIds({ name: "Renamed" }, "new", counter())).toEqual({ name: "Renamed" });
  });
});

describe("matrix rows under rowsShownIf (ENG-7264)", () => {
  const matrix = (extra: Record<string, unknown>) => ({
    name: "Page",
    elements: [{ type: "matrix", rows: [{ label: "Row" }], columns: [{ label: "Col" }], ...extra }],
  });

  test("leaves a row without an id alone, so the fill can name the missing id", () => {
    const filled = fillMissingBlockIds(
      matrix({ rowsShownIf: { element: "q1", columnId: "c1" } }),
      "new",
      counter()
    );
    expect(idAt(filled, "elements.0.rows.0")).toBeUndefined();
    // Columns and the element itself are still minted.
    expect(idAt(filled, "elements.0.columns.0")).toBeDefined();
    expect(idAt(filled, "elements.0")).toBeDefined();
  });

  test("mints a row id as usual without rowsShownIf", () => {
    expect(idAt(fillMissingBlockIds(matrix({}), "new", counter()), "elements.0.rows.0")).toBeDefined();
  });
});
