import { describe, expect, test } from "vitest";
import { MAX_SERVER_FILLED_BYTES } from "@formbricks/types/surveys/copied-options-fill";
import { SURVEY_SAVE_MAX_BODY_BYTES } from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { fillV3SurveyBlocks } from "./server-fill";

/**
 * `fillV3SurveyBlocks` (ENG-7264) joins the two server fills under one budget. These tests pin the
 * join's contract, which neither fill's own tests can: the plans of both are checked against the one
 * budget before either builds.
 */

const label = (text: string) => ({ "en-US": text });

/** A single select whose options fill an exact share of the budget, and a question copying them. */
const copyPair = (optionCount: number) => {
  const source = {
    id: "source",
    type: "multipleChoiceSingle",
    headline: label("Which do you use?"),
    choices: Array.from({ length: optionCount }, (_, index) => ({
      id: `brand${String(index)}`,
      label: label(`Brand ${String(index)}`),
    })),
  };
  const target = {
    id: "target",
    type: "multipleChoiceMulti",
    headline: label("Rate the ones you use"),
    optionsCopiedFrom: "source",
  };
  return { source, target };
};

/** An earlier matrix and the follow-up that shows its rows by one of its columns. */
const rowsPair = (rowIds: string[]) => {
  const source = {
    id: "grid",
    type: "matrix",
    headline: label("Which do you use?"),
    rows: rowIds.map((id) => ({ id })),
    columns: [{ id: "use" }],
  };
  const target = {
    id: "matrix",
    type: "matrix",
    headline: label("Rate the ones you use"),
    rows: rowIds.map((id) => ({ id })),
    columns: [{ id: "good" }],
    rowsShownIf: { element: "grid", columnId: "use" },
  };
  return { source, target };
};

const blockOf = (...elements: unknown[]) => ({ id: "blk", name: "Page", elements });

describe("fillV3SurveyBlocks (ENG-7264)", () => {
  test("refuses a write over the shared budget at the shorthand that asked last, before building either fill", () => {
    // Five questions copying 1,000 options each fit the 2 MiB budget on their own; 1,000 row show-ifs on
    // top pass it. The 1,000 options and rows per question are also the request's own per-array cap.
    const copies = copyPair(1000);
    const targets = Array.from({ length: 4 }, (_, index) => ({
      ...copies.target,
      id: `target${String(index + 1)}`,
    }));
    const rows = rowsPair(Array.from({ length: 1000 }, (_, index) => `row${String(index)}`));
    expect(
      fillV3SurveyBlocks([blockOf(copies.source, copies.target, ...targets)], { createId: () => "x" }).ok
    ).toBe(true);
    let minted = 0;
    const result = fillV3SurveyBlocks(
      [blockOf(copies.source, copies.target, ...targets, rows.source, rows.target)],
      {
        createId: () => {
          minted += 1;
          return `id${String(minted)}`;
        },
      }
    );

    expect(result.ok).toBe(false);
    expect(!result.ok && result.invalidParams[0]).toMatchObject({
      name: "blocks.0.elements.7.rowsShownIf",
      code: "limit_exceeded",
    });
    // The copies fit on their own, but the rows push the write over: nothing is built for either.
    expect(minted).toBe(0);
  });

  test("fills both shorthands when the write fits the budget", () => {
    const copies = copyPair(2);
    const rows = rowsPair(["brand0"]);
    const result = fillV3SurveyBlocks([blockOf(copies.source, copies.target, rows.source, rows.target)], {
      createId: () => "minted",
    });
    if (!result.ok) throw new Error(JSON.stringify(result.invalidParams));

    const elements = (result.blocks[0] as { elements: Record<string, unknown>[] }).elements;
    expect((elements[1].choices as { id: string }[]).map((choice) => choice.id)).toEqual([
      "brand0",
      "brand1",
    ]);
    expect(elements[3]).not.toHaveProperty("rowsShownIf");
    expect(elements[3].rows).toMatchObject([
      {
        id: "brand0",
        showIf: {
          conditions: [
            {
              leftOperand: { type: "element", value: "grid", meta: { row: "0", rowId: "brand0" } },
              operator: "equals",
              rightOperand: { type: "static", value: "0", columnId: "use" },
            },
          ],
        },
      },
    ]);
  });

  test("reports a fill problem at the shorthand, with the v3 code for it", () => {
    const { target } = copyPair(1);
    const result = fillV3SurveyBlocks([
      blockOf({
        id: "source",
        type: "multipleChoiceSingle",
        headline: label("Which do you use?"),
        choices: [],
      }),
      blockOf({ ...target, optionsCopiedFrom: "nowhere" }),
    ]);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.invalidParams[0]).toMatchObject({
      name: "blocks.1.elements.0.optionsCopiedFrom",
      code: "dangling_reference",
      missingId: "nowhere",
    });
  });

  test("caps the problems and clips the id they echo, so a body-sized id cannot answer body-sized", () => {
    const longId = "x".repeat(5000);
    const targets = Array.from({ length: 60 }, (_, index) => ({
      id: `target${String(index)}`,
      type: "multipleChoiceSingle",
      headline: label("Which one?"),
      optionsCopiedFrom: longId,
    }));

    const result = fillV3SurveyBlocks([blockOf(...targets)]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // V3_INVALID_PARAMS_MAX: 50 params, the last counting the rest.
    expect(result.invalidParams).toHaveLength(50);
    expect(result.invalidParams.at(-1)?.reason).toContain("further problems with this survey");
    for (const param of result.invalidParams.slice(0, -1)) {
      // Present and clipped: a regression that dropped them would leave the 422 without its id.
      expect(param.identifier).toHaveLength(1025);
      expect(param.missingId).toHaveLength(1025);
      expect(param.reason.length).toBeLessThanOrEqual(2049);
    }
  });
});

describe("server-fill size", () => {
  test("a full v3 body plus a full fill stays saveable in the editor, with 1 MiB to spare", () => {
    // A full request plus a full fill never breaks the next save in the editor (the editor adds its segment,
    // triggers and languages); the stored survey as a whole is bounded by `stored-size.ts` (ENG-7264).
    expect(DEFAULT_REQUEST_BODY_LIMIT_BYTES + MAX_SERVER_FILLED_BYTES + 1024 * 1024).toBeLessThanOrEqual(
      SURVEY_SAVE_MAX_BODY_BYTES
    );
  });
});
