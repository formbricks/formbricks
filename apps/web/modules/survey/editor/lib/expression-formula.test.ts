import { answer, call, ids, num, parse, references, tree } from "./__mocks__/expression-formula-fixtures";
import { describe, expect, test } from "vitest";
import { EXPRESSION_MAX_STATIC_TEXT_LENGTH } from "@formbricks/types/surveys/expressions";
import {
  FORMULA_BOX_MAX_LENGTH,
  FORMULA_MAX_LENGTH,
  formatFormula,
  formulaToOneStep,
  getShownFormulaError,
  oneStepToFormula,
} from "./expression-formula";

describe("parseFormula: typed text into the tree AI writes", () => {
  test("round(q1 + q2 * 2) with precedence", () => {
    expect(tree("round(@sat_netflix + @sat_disney * 2)")).toEqual(
      call("round", call("add", answer("sat_netflix"), call("multiply", answer("sat_disney"), num(2))))
    );
  });

  test("a chain of + is one add; brackets keep a nested one", () => {
    expect(tree("1 + 2 + 3")).toEqual(call("add", num(1), num(2), num(3)));
    expect(tree("(1 + 2) + 3")).toEqual(call("add", call("add", num(1), num(2)), num(3)));
    expect(tree("2 * 3 * 4")).toEqual(call("multiply", num(2), num(3), num(4)));
  });

  test("- and / are left to right", () => {
    expect(tree("10 - 4 - 1")).toEqual(call("subtract", call("subtract", num(10), num(4)), num(1)));
    expect(tree("8 / 2 / 2")).toEqual(call("divide", call("divide", num(8), num(2)), num(2)));
  });

  test("× ÷ − read as * / -, and a leading minus on a number is a negative number", () => {
    expect(tree("6 × 2 ÷ 3 − -1")).toEqual(
      call("subtract", call("divide", call("multiply", num(6), num(2)), num(3)), num(-1))
    );
    expect(tree("-@hours")).toEqual(call("multiply", num(-1), answer("hours")));
  });

  test("references: questions by code, fields by name (braced when not a plain name), reserved fields", () => {
    expect(tree("@score")).toEqual({ type: "variable", value: ids.variables.score });
    expect(tree("@{Plan tier}")).toEqual({ type: "hiddenField", value: ids.hiddenFields.planTier });
    expect(tree("@signup_date")).toEqual({ type: "hiddenField", value: ids.hiddenFields.signupDate });
    expect(tree("@language")).toEqual({ type: "reserved", value: "language" });
  });

  test("functions in any case, with text and dates in quotes", () => {
    expect(tree('IFEMPTY(@fav, "none")')).toEqual(
      call("ifEmpty", answer("fav"), { type: "static", value: "none" })
    );
    expect(tree("daysBetween(@last_purchase, now())")).toEqual(
      call("daysBetween", answer("last_purchase"), call("now"))
    );
    expect(tree('concat("a \\"b\\"", @fav)')).toEqual(
      call("concat", { type: "static", value: 'a "b"' }, answer("fav"))
    );
  });

  test("argument counts are left to the shared validator", () => {
    expect(tree("abs(1, 2)")).toEqual(call("abs", num(1), num(2)));
  });

  test.each([
    ["", "empty", 0],
    ["1 +", "unexpected_end", 3],
    ["1 2", "unexpected_token", 2],
    ["power(2, 3)", "unknown_function", 0],
    ["@nope + 1", "unknown_reference", 0],
    ['"open', "unclosed_text", 0],
    ["1 # 2", "unexpected_character", 2],
    ["round(1", "unexpected_end", 7],
    ["1 + @", "incomplete_reference", 4],
    ["@ + 1", "incomplete_reference", 0],
    ["1 + @{Plan tier", "unexpected_end", 4],
  ])("refuses %j with %s at %d", (text, code, position) => {
    expect(parse(text)).toEqual({ ok: false, error: expect.objectContaining({ code, position }) });
  });

  test("a number may start with its decimal point, and text may sit in curly quotes", () => {
    expect(tree(".5 + 1")).toEqual(call("add", num(0.5), num(1)));
    expect(tree("concat(“a”, @fav)")).toEqual(call("concat", { type: "static", value: "a" }, answer("fav")));
  });

  test("the longest text the parser takes fits a stored step, so the formula's length is the only limit", () => {
    const longest = `"${"x".repeat(FORMULA_MAX_LENGTH - 2)}"`;
    const value = (tree(longest) as { value: string }).value;
    expect(value.length).toBeLessThanOrEqual(EXPRESSION_MAX_STATIC_TEXT_LENGTH);
    expect(parse(`"${"x".repeat(FORMULA_MAX_LENGTH - 1)}"`)).toEqual({
      ok: false,
      error: { code: "too_long", position: FORMULA_MAX_LENGTH },
    });
  });

  test("a paste over the limit says it is too long, even where the box clips it (ENG-7028)", () => {
    const paste = "1+".repeat(FORMULA_BOX_MAX_LENGTH) + "1";
    const tooLong = { ok: false, error: { code: "too_long", position: FORMULA_MAX_LENGTH } };
    // Cut at FORMULA_MAX_LENGTH, the paste ends in `+` and reads as "ends too early": the old bug.
    expect(parse(paste.slice(0, FORMULA_MAX_LENGTH))).toMatchObject({
      ok: false,
      error: { code: "unexpected_end" },
    });
    // What the box holds of it is still over the limit, so it says too long.
    expect(FORMULA_BOX_MAX_LENGTH).toBeGreaterThan(FORMULA_MAX_LENGTH);
    expect(parse(paste.slice(0, FORMULA_BOX_MAX_LENGTH))).toEqual(tooLong);
  });
});

describe("oneStepToFormula: turning the formula toggle on for a one-step calculation", () => {
  test.each([
    ["add 1", { operator: "add", value: { type: "static", value: 1 } }, "ifEmpty(@score, 0) + 1"],
    [
      "divide by an answer",
      { operator: "divide", value: { type: "element", value: "hours" } },
      "ifEmpty(@score, 0) / @hours",
    ],
    [
      "assign a field",
      { operator: "assign", value: { type: "variable", value: ids.variables.tenureDays } },
      "@tenure_days",
    ],
    [
      "concat text",
      { operator: "concat", value: { type: "static", value: "-x" } },
      'concat(ifEmpty(@score, ""), "-x")',
    ],
  ])("%s", (_label, action, text) => {
    expect(formatFormula(oneStepToFormula({ variableId: ids.variables.score, ...action }), references)).toBe(
      text
    );
  });
});

describe("formulaToOneStep: turning the formula off goes back to one step when nothing is lost", () => {
  const score = ids.variables.score;
  const back = (text: string) => formulaToOneStep(tree(text), score);

  test.each([
    ["ifEmpty(@score, 0) + 1", { operator: "add", value: { type: "static", value: 1 } }],
    ["ifEmpty(@score, 0) - 2", { operator: "subtract", value: { type: "static", value: 2 } }],
    ["ifEmpty(@score, 0) * @hours", { operator: "multiply", value: { type: "element", value: "hours" } }],
    ["ifEmpty(@score, 0) / 4", { operator: "divide", value: { type: "static", value: 4 } }],
    ['concat(ifEmpty(@score, ""), "-x")', { operator: "concat", value: { type: "static", value: "-x" } }],
    ["@tenure_days", { operator: "assign", value: { type: "variable", value: ids.variables.tenureDays } }],
    ["7", { operator: "assign", value: { type: "static", value: 7 } }],
  ])("%s", (text, oneStep) => {
    expect(back(text)).toEqual(oneStep);
  });

  test("every one-step calculation comes back as itself", () => {
    const oneSteps = [
      { operator: "add", value: { type: "static" as const, value: 1 } },
      { operator: "divide", value: { type: "element" as const, value: "hours" } },
      { operator: "concat", value: { type: "static" as const, value: "-x" } },
      { operator: "assign", value: { type: "hiddenField" as const, value: "panel_id" } },
    ];
    for (const oneStep of oneSteps) {
      expect(formulaToOneStep(oneStepToFormula({ variableId: score, ...oneStep }), score)).toEqual(oneStep);
    }
  });

  test("an empty formula is an empty value to assign", () => {
    expect(formulaToOneStep({ type: "static", value: "" }, score)).toEqual({
      operator: "assign",
      value: { type: "static", value: "" },
    });
  });

  test.each([
    ["more than one step", "ifEmpty(@score, 0) + 1 + 2"],
    ["a function one step can't write", "round(@sat_netflix)"],
    ["another field's current value", "ifEmpty(@tenure_days, 0) + 1"],
    ["a fallback other than empty-counts-as-zero", "ifEmpty(@score, 5) + 1"],
    ["the field's value without ifEmpty", "@score + 1"],
    ["a nested operand", "ifEmpty(@score, 0) + (1 + 2)"],
  ])("%s can't be one step", (_label, text) => {
    expect(back(text)).toBeNull();
  });
});

describe("getShownFormulaError: what the box says while it is typed in", () => {
  const shown = (text: string, isReferenceMenuOpen = false) => {
    const result = parse(text);
    return result.ok ? null : getShownFormulaError(result.error, { text, isReferenceMenuOpen });
  };

  test("a bare @ just typed is a reference being picked, not a mistake", () => {
    expect(shown("@")).toBeNull();
    expect(shown("round(@q1 * @ ")).toBeNull();
  });

  test("a bare @ with more formula after it is reported, without naming a reference", () => {
    expect(shown("@ + 1")).toEqual({ code: "incomplete_reference", position: 0 });
  });

  test("nothing is reported while the reference menu is open", () => {
    expect(shown("1 + ", true)).toBeNull();
    expect(shown("1 + ")).toEqual(expect.objectContaining({ code: "unexpected_end" }));
  });

  test("other mistakes are reported as parsed", () => {
    expect(shown("@nope")).toEqual(expect.objectContaining({ code: "unknown_reference", detail: "nope" }));
  });

  test("nothing is reported mid-typing; the same mistake shows once typing pauses or the box loses focus", () => {
    const result = parse("ro(");
    if (result.ok) throw new Error("expected a parse error");
    expect(
      getShownFormulaError(result.error, { text: "ro(", isReferenceMenuOpen: false, isTyping: true })
    ).toBeNull();
    expect(
      getShownFormulaError(result.error, { text: "ro(", isReferenceMenuOpen: false, isTyping: false })
    ).toEqual(expect.objectContaining({ code: "unknown_function" }));
  });
});
