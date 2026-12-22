import { answer, call, ids, num, parse, references, tree } from "./__mocks__/expression-formula-fixtures";
import { describe, expect, test } from "vitest";
import { type TExpression } from "@formbricks/types/surveys/expressions";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import {
  FORMULA_CHIP_FUNCTIONS,
  FORMULA_FUNCTION_EXAMPLES,
  FORMULA_MAX_LENGTH,
  formatFormula,
  formatReferenceToken,
  getFormulaExample,
  getFormulaIssues,
  getFormulaSlot,
  getFormulaToWriteOnBlur,
  getFunctionFit,
  getFunctionResultType,
  getFunctionSnippet,
  insertIntoFormula,
  parseFormula,
  segmentFormulaText,
} from "./expression-formula";

describe("getFormulaToWriteOnBlur: a half-typed formula never keeps the last one that parsed", () => {
  test("text that doesn't parse writes the empty formula, which a save refuses at the step", () => {
    // Stored `@sat_netflix * 20`; the author typed `round(` in front and left the box.
    expect(getFormulaToWriteOnBlur("round(@sat_netflix * 20", references)).toEqual({
      type: "static",
      value: "",
    });
    expect(getFormulaToWriteOnBlur("@nope + 1", references)).toEqual({ type: "static", value: "" });
  });

  test("a formula over the length limit writes the empty formula, never a parsed one", () => {
    const tooLong = "1+".repeat(FORMULA_MAX_LENGTH / 2) + "1";
    expect(getFormulaToWriteOnBlur(tooLong, references)).toEqual({ type: "static", value: "" });
  });

  test("a formula that parses, or an emptied box, was already written while typing", () => {
    expect(getFormulaToWriteOnBlur("round(@sat_netflix * 20)", references)).toBeNull();
    expect(getFormulaToWriteOnBlur("  ", references)).toBeNull();
  });
});

describe("chips and @ insert at the cursor", () => {
  test("a function chip inserts its brackets with the cursor inside; now() puts it after", () => {
    const round = getFunctionSnippet("round");
    expect(
      insertIntoFormula("1 + ", { start: 4, end: 4 }, round.text, { cursorOffset: round.cursorOffset })
    ).toEqual({
      text: "1 + round()",
      cursor: 10,
    });
    expect(getFunctionSnippet("now")).toEqual({ text: "now()", cursorOffset: 5 });
  });

  test("a picked reference replaces the @ just typed, and a selection", () => {
    expect(insertIntoFormula("1 + @", { start: 5, end: 5 }, "@score", { replaceTypedAt: true })).toEqual({
      text: "1 + @score",
      cursor: 10,
    });
    expect(insertIntoFormula("1 + 2", { start: 4, end: 5 }, "@score")).toEqual({
      text: "1 + @score",
      cursor: 10,
    });
  });
});

describe("formula box help: the placeholder and the function chips", () => {
  test("the placeholder's example uses the first number question answered by the time the step runs", () => {
    // Ratings is the second block: from there on, its first rating is the example.
    expect(getFormulaExample(references, 1)).toBe("round(@sat_netflix * 20)");
    expect(getFormulaExample(references, 4)).toBe("round(@sat_netflix * 20)");
  });

  test("with no number question answered yet, the example is a generic one", () => {
    expect(getFormulaExample(references, 0)).toBe("round(@q1 * 20)");
    expect(getFormulaExample(references, -1)).toBe("round(@q1 * 20)");
    expect(getFormulaExample([], 3)).toBe("round(@q1 * 20)");
  });

  test("the chips offer every function but the four the operators write", () => {
    expect(FORMULA_CHIP_FUNCTIONS).toEqual([
      "round",
      "min",
      "max",
      "abs",
      "ifEmpty",
      "concat",
      "now",
      "daysBetween",
    ]);
  });

  test("every chip's example is a formula that calls that function", () => {
    const generic = (["q1", "q2"] as const).map((token, blockIdx) => ({
      token,
      leaf: { type: "element" as const, value: token },
      group: "question" as const,
      usable: true,
      blockIdx,
    }));
    for (const fn of FORMULA_CHIP_FUNCTIONS) {
      const parsed = parseFormula(FORMULA_FUNCTION_EXAMPLES[fn], generic);
      expect(parsed.ok && parsed.expression).toMatchObject({ type: "call", fn });
    }
  });
});

describe("getFormulaIssues: what a save would refuse, while typing", () => {
  test("text in arithmetic is named at its path; a fitting formula has none", () => {
    expect(getFormulaIssues(tree("@hours + @apple_reason"), ids.variables.score, surveyFlowFixture)).toEqual([
      {
        path: ["args", 1],
        message: "Expression: + needs numbers, got text",
        // What the formula box words in the author's language.
        code: "needs_numbers",
        params: { fn: "+", wanted: "number", got: "text" },
      },
    ]);
    expect(getFormulaIssues(tree("now()"), ids.variables.signedUpAt, surveyFlowFixture)).toEqual([]);
  });
});

describe("formatFormula: a stored tree as text that parses back to the same tree", () => {
  const roundTrip = (expression: TExpression) => parse(formatFormula(expression, references));

  test.each([
    ["the fixture's score step", "round(ifEmpty(@sat_netflix, 0) + ifEmpty(@sat_disney, 0) * 2, 1)"],
    ["nested same operation", "(1 + 2) + 3"],
    ["right-hand subtraction", "10 - (4 - 1)"],
    ["a sum inside a product", "(@hours + 1) * 2"],
    ["a negative number", "@hours - -3"],
    ["text with a quote", 'concat("say \\"hi\\"", @fav)'],
    ["a braced field", "concat(@{Plan tier}, @segment)"],
  ])("%s", (_label, text) => {
    const expression = tree(text);

    expect(formatFormula(expression, references)).toBe(text);
    expect(roundTrip(expression)).toEqual({ ok: true, expression });
  });

  test("every Set value step of the shared fixture round-trips", () => {
    const expressions = surveyFlowFixture.blocks
      .flatMap((block) => block.logic ?? [])
      .flatMap((rule) => rule.actions)
      .flatMap((action) =>
        action.objective === "calculate" && action.value.type === "expression" ? [action.value.value] : []
      );

    expect(expressions.length).toBeGreaterThan(0);
    for (const expression of expressions) {
      expect(roundTrip(expression)).toEqual({ ok: true, expression });
    }
  });

  test("a reference the survey no longer has reads as its stored id", () => {
    expect(formatFormula(call("add", answer("gone"), num(1)) as TExpression, references)).toBe("@gone + 1");
    expect(formatReferenceToken("a b")).toBe("@{a b}");
  });
});

describe("segmentFormulaText: references drawn as chips, the text unchanged (ENG-6950)", () => {
  const segments = (text: string) => segmentFormulaText(text, references);

  test("splits references from the text around them, and joins back into the same text", () => {
    const text = "round(@sat_netflix + @{Plan tier} * 2)";
    const result = segments(text);

    expect(result.map((segment) => segment.text).join("")).toBe(text);
    expect(result.filter((segment) => segment.kind === "reference").map((segment) => segment.text)).toEqual([
      "@sat_netflix",
      "@{Plan tier}",
    ]);
  });

  test("each chip names the leaf it stands for, so chips round-trip to the stored tree unchanged", () => {
    const expressions = surveyFlowFixture.blocks
      .flatMap((block) => block.logic ?? [])
      .flatMap((rule) => rule.actions)
      .flatMap((action) =>
        action.objective === "calculate" && action.value.type === "expression" ? [action.value.value] : []
      );
    const leavesOf = (node: TExpression): TExpression[] => {
      if (node.type === "call") return node.args.flatMap(leavesOf);
      return node.type === "static" ? [] : [node];
    };

    expect(expressions.length).toBeGreaterThan(0);
    for (const expression of expressions) {
      const text = formatFormula(expression, references);
      const chips = segments(text).flatMap((segment) =>
        segment.kind === "reference" ? [segment.reference?.leaf] : []
      );
      expect(chips).toEqual(leavesOf(expression));
      expect(
        parse(
          segments(text)
            .map((segment) => segment.text)
            .join("")
        )
      ).toEqual({ ok: true, expression });
    }
  });

  test("a reference nothing answers to is a broken chip", () => {
    const [chip] = segments("@gone + 1");
    expect(chip).toMatchObject({ kind: "reference", token: "gone", text: "@gone" });
    expect(chip.kind === "reference" && chip.reference).toBeUndefined();
  });

  test("an @ inside quotes, a lone @ and an unclosed brace stay text", () => {
    expect(segments('concat("@sat_netflix", @)')).toEqual([
      { kind: "text", text: 'concat("@sat_netflix", @)', start: 0 },
    ]);
    expect(segments("@{Plan").every((segment) => segment.kind === "text")).toBe(true);
    expect(segments('"unclosed @hours').every((segment) => segment.kind === "text")).toBe(true);
  });
});

describe("getFormulaSlot and getFunctionFit: function chips that fit at the cursor (ENG-6950)", () => {
  const at = (text: string, target: "number" | "text" | "date" = "number") => {
    // One "|" marks the cursor: cut it out by position.
    const cursor = text.indexOf("|");
    const formula = text.slice(0, cursor) + text.slice(cursor + 1);
    return getFormulaSlot(formula, { start: cursor, end: cursor }, target);
  };
  const fitting = (slot: ReturnType<typeof getFormulaSlot>) =>
    FORMULA_CHIP_FUNCTIONS.filter((fn) => getFunctionFit(fn, slot).fits);

  test("function results come from the shared type rules", () => {
    expect(getFunctionResultType("round")).toBe("number");
    expect(getFunctionResultType("daysBetween")).toBe("number");
    expect(getFunctionResultType("concat")).toBe("text");
    expect(getFunctionResultType("now")).toBe("date");
    expect(getFunctionResultType("ifEmpty")).toBe("any");
  });

  test("at the top of an empty box, the target field's type decides", () => {
    expect(at("|", "number")).toEqual({ wanted: "number", context: { kind: "field" } });
    expect(fitting(at("|", "number"))).toEqual(["round", "min", "max", "abs", "ifEmpty", "daysBetween"]);
    expect(fitting(at("|", "text"))).toEqual(["ifEmpty", "concat"]);
    expect(fitting(at("|", "date"))).toEqual(["ifEmpty", "now"]);
  });

  test("now() fits inside daysBetween() even when the target holds a number", () => {
    const slot = at("daysBetween(|)");
    expect(slot).toEqual({ wanted: "date", context: { kind: "function", fn: "daysBetween" } });
    expect(getFunctionFit("now", slot)).toEqual({ fits: true });
    expect(getFunctionFit("round", slot)).toEqual({ fits: false, returns: "number" });
    expect(at("daysBetween(@last_purchase, |)").wanted).toBe("date");
  });

  test("concat() doesn't fit a number field, and says what it returns", () => {
    expect(getFunctionFit("concat", at("|", "number"))).toEqual({ fits: false, returns: "text" });
  });

  test("next to an arithmetic operator a number fits, whatever the target", () => {
    expect(at("@hours + |", "text")).toEqual({
      wanted: "number",
      context: { kind: "operator", symbol: "+" },
    });
    expect(at("| * 2", "text").wanted).toBe("number");
    expect(at("@hours × |", "text").wanted).toBe("number");
  });

  test("plain brackets and ifEmpty() pass the outer type through; concat() takes anything", () => {
    expect(at("round((|))").wanted).toBe("number");
    expect(at("ifEmpty(|, 0)", "date")).toEqual({ wanted: "date", context: { kind: "field" } });
    expect(at("daysBetween(ifEmpty(|, now()), now())").wanted).toBe("date");
    expect(at('concat("a", |)', "number")).toEqual({
      wanted: "any",
      context: { kind: "function", fn: "concat" },
    });
  });

  test("a closed function no longer counts, and a comma moves to the next argument", () => {
    expect(at("daysBetween(now(), now()) + round(|)", "text")).toEqual({
      wanted: "number",
      context: { kind: "function", fn: "round" },
    });
    expect(at('concat("a(", |)', "number").wanted).toBe("any");
  });

  test("inside quoted text nothing is ruled out", () => {
    expect(at('concat("ab|', "number").wanted).toBe("any");
  });
});
