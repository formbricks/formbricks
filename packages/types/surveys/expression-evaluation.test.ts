import { describe, expect, test } from "vitest";
import type { TEmbeddedDataType } from "../embedded-data";
import { type TExpressionContext, evaluateExpression, evaluateSetValue } from "./expression-evaluation";
import type { TExpression } from "./expressions";

const ctx: TExpressionContext = { survey: { blocks: [] }, data: {}, variables: {}, language: "default" };

// A stored tree or field the types rule out (one not re-parsed since the schema changed) reads as empty.
describe("values the schema doesn't know", () => {
  test("a node of an unknown type evaluates to empty", () => {
    expect(evaluateExpression({ type: "unknown" } as unknown as TExpression, ctx)).toBeUndefined();
  });

  test("a Set value into a field of an unknown data type writes the empty string", () => {
    expect(evaluateSetValue({ type: "static", value: 5 }, "colour" as TEmbeddedDataType, ctx)).toBe("");
  });
});
