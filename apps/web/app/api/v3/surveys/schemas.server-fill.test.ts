import { describe, expect, test } from "vitest";
import { z } from "zod";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { MAX_SERVER_FILLED_OPTIONS } from "@formbricks/types/surveys/copied-options-fill";
import { ZV3CreateSurveyBody, ZV3PatchSurveyBody, formatV3ZodInvalidParams } from "./schemas";

const validCreateBody = {
  workspaceId: "clxx1234567890123456789012",
  name: "Product Feedback",
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: { "en-US": "What should we improve?" },
          required: true,
        },
      ],
    },
  ],
};

describe("ZV3CreateSurveyBody: ids, copies and fills (ENG-7264)", () => {
  test("generates every structural id a create leaves out (ENG-7264)", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      blocks: [
        {
          name: "No ids anywhere",
          elements: [
            {
              type: "multipleChoiceSingle",
              headline: { "en-US": "Pick one" },
              required: true,
              choices: [{ label: { "en-US": "Yes" } }, { label: { "en-US": "No" } }],
            },
          ],
          logic: [
            {
              conditions: { connector: "and", conditions: [] },
              actions: [{ objective: "markLowQuality" }],
            },
          ],
        },
      ],
      endings: [{ type: "endScreen", headline: { "en-US": "Thanks" } }],
    });

    const [block] = parsed.blocks;
    const [element] = block.elements;
    expect(element.id).toMatch(/^[0-9a-z]+$/);
    expect(
      element.type === TSurveyElementTypeEnum.MultipleChoiceSingle &&
        element.choices.map((choice) => choice.id)
    ).toEqual([expect.stringMatching(/^[0-9a-z]+$/), expect.stringMatching(/^[0-9a-z]+$/)]);
    expect(block.logic?.[0]).toMatchObject({
      id: expect.any(String),
      conditions: { id: expect.any(String) },
      actions: [{ id: expect.any(String) }],
    });
    expect(parsed.endings[0].id).toMatch(/^[0-9a-z]+$/);
  });

  test("writes the copies for a question that only names optionsCopiedFrom (ENG-7264)", () => {
    const parsed = ZV3CreateSurveyBody.parse({
      ...validCreateBody,
      blocks: [
        {
          name: "Brands",
          elements: [
            {
              id: "known",
              type: "multipleChoiceMulti",
              headline: { "en-US": "Which brands do you know?" },
              required: true,
              choices: [{ label: { "en-US": "Acme" } }, { label: { "en-US": "Globex" } }],
            },
          ],
        },
        {
          name: "Favourite",
          elements: [
            {
              id: "favourite",
              type: "multipleChoiceSingle",
              headline: { "en-US": "Which one is your favourite?" },
              required: true,
              optionsCopiedFrom: "known",
            },
          ],
        },
      ],
    });

    const [source] = parsed.blocks[0].elements;
    const [target] = parsed.blocks[1].elements;
    if (
      source.type !== TSurveyElementTypeEnum.MultipleChoiceMulti ||
      target.type !== TSurveyElementTypeEnum.MultipleChoiceSingle
    ) {
      throw new Error("unexpected element types");
    }
    expect(target.choices.map((choice) => choice.id)).toEqual(source.choices.map((c) => c.id));
    expect(target.choices[0].showIf).toMatchObject({
      connector: "and",
      conditions: [
        {
          leftOperand: { type: "element", value: "known" },
          operator: "includesOneOf",
          rightOperand: { type: "static", value: [source.choices[0].id] },
        },
      ],
    });
  });

  test("expands a matrix's rowsShownIf into row show-ifs that pass validation (ENG-7264)", () => {
    const axis = (...ids: string[]) => ids.map((id) => ({ id, label: { "en-US": id } }));
    const usage = {
      id: "usage",
      type: "matrix",
      headline: { "en-US": "Which do you use?" },
      required: true,
      rows: axis("acme", "globex"),
      columns: axis("use", "dont"),
    };
    const rating = {
      id: "rating",
      type: "matrix",
      headline: { "en-US": "Rate the ones you use" },
      required: true,
      rows: axis("acme", "globex"),
      columns: axis("bad", "good"),
      rowsShownIf: { element: "usage", columnId: "use" },
    };
    const parsed = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        { name: "Usage", elements: [usage] },
        { name: "Rating", elements: [rating] },
      ],
    });

    expect(parsed.error?.issues).toBeUndefined();
    const element = parsed.data?.blocks[1].elements[0];
    expect(element).not.toHaveProperty("rowsShownIf");
    expect(
      element?.type === TSurveyElementTypeEnum.Matrix && element.rows[1].showIf?.conditions[0]
    ).toMatchObject({
      leftOperand: { type: "element", value: "usage", meta: { rowId: "globex" } },
      operator: "equals",
      rightOperand: { type: "static", columnId: "use" },
    });

    const unknownColumn = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        { name: "Usage", elements: [usage] },
        { name: "Rating", elements: [{ ...rating, rowsShownIf: { element: "usage", columnId: "bad" } }] },
      ],
    });
    expect(unknownColumn.error?.issues.map((issue) => issue.path.join("."))).toEqual([
      "blocks.1.elements.0.rowsShownIf.columnId",
    ]);
  });

  test("a create reports the reference a failed copy could not resolve, as PATCH does (ENG-7264)", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [
        {
          name: "Favourite",
          elements: [
            {
              id: "favourite",
              type: "multipleChoiceSingle",
              headline: { "en-US": "Which one?" },
              required: true,
              optionsCopiedFrom: "nowhere",
            },
          ],
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(formatV3ZodInvalidParams(result.error as z.ZodError, "body")).toEqual([
      expect.objectContaining({
        name: "blocks.0.elements.0.optionsCopiedFrom",
        code: "dangling_reference",
        missingId: "nowhere",
      }),
    ]);
  });

  test.each([
    ["a missing", "nowhere", "dangling_reference"],
    ["a later", "later", "misordered_reference"],
    ["a self", "favourite", "invalid_reference"],
  ])(
    "reports %s copy source at optionsCopiedFrom, not as missing choices (ENG-7264)",
    (_, sourceId, code) => {
      const result = ZV3CreateSurveyBody.safeParse({
        ...validCreateBody,
        blocks: [
          {
            name: "Intro",
            elements: [{ id: "intro", type: "openText", headline: { "en-US": "Hi" }, required: false }],
          },
          {
            name: "Favourite",
            elements: [
              {
                id: "favourite",
                type: "multipleChoiceSingle",
                headline: { "en-US": "Which one is your favourite?" },
                required: true,
                optionsCopiedFrom: sourceId,
              },
              {
                id: "later",
                type: "multipleChoiceMulti",
                headline: { "en-US": "Which brands do you know?" },
                required: true,
                choices: [{ label: { "en-US": "Acme" } }, { label: { "en-US": "Globex" } }],
              },
            ],
          },
        ],
      });

      expect(result.success).toBe(false);
      const paths = result.error?.issues.map((issue) => issue.path.join("."));
      expect(paths).toEqual(["blocks.1.elements.0.optionsCopiedFrom"]);
      expect(formatV3ZodInvalidParams(result.error as z.ZodError, "body")[0]).toMatchObject({ code });
    }
  );

  describe("server-fill budget on create (ENG-7264)", () => {
    // 100 options copied into each target: the 2 MiB byte budget runs out after a few dozen targets.
    const budgetBody = (targets: number) => ({
      ...validCreateBody,
      blocks: [
        {
          name: "Source",
          elements: [
            {
              id: "brands",
              type: "multipleChoiceMulti",
              headline: { "en-US": "Brands" },
              required: false,
              choices: Array.from({ length: 100 }, (_, index) => ({ label: { "en-US": `Option ${index}` } })),
            },
          ],
        },
        ...Array.from({ length: targets }, (_, index) => ({
          name: `Target ${index}`,
          elements: [
            {
              id: `target${index}`,
              type: "multipleChoiceSingle",
              headline: { "en-US": "Target" },
              required: false,
              optionsCopiedFrom: "brands",
            },
          ],
        })),
      ],
    });

    const limitPath = (targets: number) => {
      const result = ZV3CreateSurveyBody.safeParse(budgetBody(targets));
      if (result.success) return null;
      expect(result.error.issues).toHaveLength(1);
      expect(formatV3ZodInvalidParams(result.error, "body")[0]).toMatchObject({ code: "limit_exceeded" });
      return result.error.issues[0].path.join(".");
    };

    test("fills copies up to the budget and refuses the first target past it", () => {
      const refusedAt = limitPath(120);
      const match = /^blocks\.(\d+)\.elements\.0\.optionsCopiedFrom$/.exec(refusedAt ?? "");
      expect(match).not.toBeNull();
      const firstOver = Number(match?.[1]);
      // Every target before it fits: the write with exactly those is accepted.
      expect(firstOver).toBeGreaterThan(1);
      expect(limitPath(firstOver - 1)).toBeNull();
      expect(limitPath(firstOver)).toBe(refusedAt);
      // The byte budget, not the item count, is what binds here.
      expect((firstOver - 1) * 100).toBeLessThan(MAX_SERVER_FILLED_OPTIONS);
    });
  });

  test("states the real id rule instead of 'Invalid cuid2' (ENG-7264)", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      blocks: [{ ...validCreateBody.blocks[0], id: "blk_a1" }],
    });

    expect(result.success).toBe(false);
    const issue = result.error?.issues.find((candidate) => candidate.path.join(".") === "blocks.0.id");
    expect(issue?.message).toBe(
      "Invalid id: use lowercase letters a–z and digits 0–9 only, no capitals, `_` or `-`"
    );
  });

  describe("an unknown validation rule type names the element type's rules (ENG-7264)", () => {
    const withRule = (element: Record<string, unknown>, ruleType: string) => ({
      ...validCreateBody,
      blocks: [
        {
          ...validCreateBody.blocks[0],
          elements: [
            { ...element, validation: { logic: "and", rules: [{ type: ruleType, params: { min: 1 } }] } },
          ],
        },
      ],
    });
    const ruleTypeIssue = (body: unknown) => {
      const result = ZV3CreateSurveyBody.safeParse(body);
      expect(result.success).toBe(false);
      return formatV3ZodInvalidParams(result.error!, "data").find(
        (param) => param.name === "blocks.0.elements.0.validation.rules.0.type"
      );
    };
    const ranking = {
      id: "brands",
      type: "ranking",
      headline: { "en-US": "Rank these" },
      required: true,
      choices: [
        { id: "acme", label: { "en-US": "Acme" } },
        { id: "globex", label: { "en-US": "Globex" } },
      ],
    };

    test("lists the rules a ranking takes", () => {
      expect(ruleTypeIssue(withRule(ranking, "maxRanks"))?.reason).toBe(
        "Unknown validation rule type 'maxRanks'. A ranking element takes: minRanked, maxRanked, rankAll"
      );
    });

    test("says when the element type takes no rules", () => {
      const signature = { id: "sig", type: "signature", headline: { "en-US": "Sign" }, required: true };
      expect(ruleTypeIssue(withRule(signature, "minLength2"))?.reason).toBe(
        "Unknown validation rule type 'minLength2'. A signature element takes no validation rules"
      );
    });

    test("echoes at most 64 characters of an unknown rule type", () => {
      const reason = ruleTypeIssue(withRule(ranking, "x".repeat(5000)))?.reason;
      expect(reason).toBe(
        `Unknown validation rule type '${"x".repeat(64)}…'. A ranking element takes: minRanked, maxRanked, rankAll`
      );
    });

    test("leaves a known rule type to the schema", () => {
      expect(ZV3CreateSurveyBody.safeParse(withRule(ranking, "maxRanked")).success).toBe(true);
    });
  });

  test("generates a missing ending id on create instead of reporting it (ENG-7264)", () => {
    const result = ZV3CreateSurveyBody.safeParse({
      ...validCreateBody,
      endings: [
        {
          type: "endScreen",
          headline: { "en-US": "Thanks!" },
        },
      ],
    });

    expect(result.success).toBe(true);
    expect(result.data?.endings[0].id).toMatch(/^[0-9a-z]+$/);
  });
});

describe("ZV3PatchSurveyBody: ids (ENG-7264)", () => {
  test("generates rule and condition ids but never an element's (ENG-7264)", () => {
    const block = {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [{ ...validCreateBody.blocks[0].elements[0] }],
      logic: [
        { conditions: { connector: "and", conditions: [] }, actions: [{ objective: "markLowQuality" }] },
      ],
    };

    const parsed = ZV3PatchSurveyBody.parse({ blocks: [block] });
    expect(parsed.blocks?.[0].logic?.[0]).toMatchObject({
      id: expect.any(String),
      conditions: { id: expect.any(String) },
      actions: [{ id: expect.any(String) }],
    });

    const { id: _dropped, ...elementWithoutId } = block.elements[0];
    const missing = ZV3PatchSurveyBody.safeParse({ blocks: [{ ...block, elements: [elementWithoutId] }] });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.some((issue) => issue.path.join(".") === "blocks.0.elements.0.id")).toBe(
      true
    );
  });

  test("never generates a block or variable id on patch (ENG-7264)", () => {
    const result = ZV3PatchSurveyBody.safeParse({
      blocks: [
        {
          name: "Missing ID Block",
          elements: validCreateBody.blocks[0].elements,
        },
      ],
      variables: [
        {
          name: "score",
          type: "number",
          value: 0,
        },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual([
      "blocks.0.id",
      "variables.0.id",
    ]);
  });
});

describe("survey name length (ENG-7264)", () => {
  test.each(["n", "😀"])(
    "PATCH accepts 2000 copies of %s and reports limit_exceeded at 2001",
    (character) => {
      const atCap = character.repeat(2000);
      expect(ZV3PatchSurveyBody.safeParse({ name: atCap }).success).toBe(true);
      const over = ZV3PatchSurveyBody.safeParse({ name: atCap + character });
      expect(!over.success && formatV3ZodInvalidParams(over.error, "data")).toEqual([
        { name: "name", reason: "Survey name must be at most 2000 characters", code: "limit_exceeded" },
      ]);
    }
  );

  test("create uses stored size instead of the PATCH name limit", () => {
    expect(ZV3CreateSurveyBody.safeParse({ ...validCreateBody, name: "n".repeat(2001) }).success).toBe(true);
  });
});
