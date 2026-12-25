import { z } from "zod";
import {
  EXPRESSION_FUNCTIONS,
  EXPRESSION_FUNCTION_ARITY,
  EXPRESSION_MAX_ARGS,
  EXPRESSION_MAX_ROUND_DECIMALS,
  EXPRESSION_MAX_STATIC_TEXT_LENGTH,
  type TExpression,
  type TExpressionFunction,
  findUnparsedLimitViolation,
  getExpressionLimitIssues,
  isExpressionOverLimits,
} from "./expression-tree";
import { ZDynamicLogicFieldValue } from "./logic";

export {
  EXPRESSION_FUNCTIONS,
  EXPRESSION_FUNCTION_ARITY,
  EXPRESSION_MAX_ARGS,
  EXPRESSION_MAX_DEPTH,
  EXPRESSION_MAX_NODES,
  EXPRESSION_MAX_ROUND_DECIMALS,
  EXPRESSION_MAX_STATIC_TEXT_LENGTH,
  expressionReferences,
  getExpressionLimitIssues,
  isExpressionOverLimits,
  type TExpression,
  type TExpressionCall,
  type TExpressionFunction,
  type TExpressionLeaf,
  type TExpressionStatic,
} from "./expression-tree";

/**
 * The schemas of a Set value expression. The tree itself, its function catalogue and its limits are in
 * `./expression-tree`.
 */

export const ZExpressionFunction = z.enum(EXPRESSION_FUNCTIONS, {
  error: "Expression: unknown function",
});

const ZExpressionStatic = z.object({
  type: z.literal("static"),
  value: z.union([z.number(), z.string().max(EXPRESSION_MAX_STATIC_TEXT_LENGTH)]),
});

const describeArity = ({ min, max }: { min: number; max: number }): string => {
  if (min === max) return `exactly ${String(min)}`;
  if (max === EXPRESSION_MAX_ARGS) return `${String(min)} to ${String(max)}`;
  return `${String(min)} or ${String(max)}`;
};

const isExpressionFunction = (fn: string): fn is TExpressionFunction =>
  (EXPRESSION_FUNCTIONS as readonly string[]).includes(fn);

// `fn` is checked in the refinement rather than as an enum: an enum miss fails the node's shape, and a
// union of shapes then reports "Invalid input" on the whole action instead of the path to the name.
const ZExpressionCall = z
  .object({
    type: z.literal("call"),
    fn: z.string(),
    args: z.array(z.lazy(() => ZExpression)).max(EXPRESSION_MAX_ARGS),
  })
  .superRefine((node, ctx) => {
    if (!isExpressionFunction(node.fn)) {
      ctx.addIssue({
        code: "custom",
        message: `Expression: unknown function ${node.fn}()`,
        path: ["fn"],
      });
      return;
    }
    const arity = EXPRESSION_FUNCTION_ARITY[node.fn];
    if (node.args.length < arity.min || node.args.length > arity.max) {
      ctx.addIssue({
        code: "custom",
        message: `Expression: ${node.fn}() takes ${describeArity(arity)} arguments, got ${String(node.args.length)}`,
        path: ["args"],
      });
      return;
    }

    if (node.fn === "round" && node.args.length === 2) {
      const decimals = node.args[1];
      const isWholeNumber =
        decimals.type === "static" &&
        typeof decimals.value === "number" &&
        Number.isInteger(decimals.value) &&
        decimals.value >= 0 &&
        decimals.value <= EXPRESSION_MAX_ROUND_DECIMALS;
      if (!isWholeNumber) {
        ctx.addIssue({
          code: "custom",
          message: `Expression: round()'s decimals must be a fixed whole number from 0 to ${String(EXPRESSION_MAX_ROUND_DECIMALS)}`,
          path: ["args", 1],
        });
      }
    }
  });

export const ZExpression = z.union([ZExpressionStatic, ZDynamicLogicFieldValue, ZExpressionCall], {
  error: "Expression: invalid node",
}) as unknown as z.ZodType<TExpression>;

/** A tree, refused on depth or node count before it is parsed (see {@link findUnparsedLimitViolation}). */
const ZDepthBoundedExpression = z
  .unknown()
  .superRefine((value, ctx) => {
    const violation = findUnparsedLimitViolation(value);
    if (violation) ctx.addIssue({ code: "custom", message: violation.message, path: violation.path });
  })
  .pipe(ZExpression);

/** The `value` of a Set value step: `{ type: "expression", value: <tree> }`. */
export const ZExpressionValue = z
  .object({
    type: z.literal("expression"),
    value: ZDepthBoundedExpression,
  })
  .superRefine((value, ctx) => {
    // Depth and node count are refused (once, at their path) before the tree is parsed.
    if (isExpressionOverLimits(value.value)) return;
    for (const issue of getExpressionLimitIssues(value.value)) {
      ctx.addIssue({ code: "custom", message: issue.message, path: ["value", ...issue.path] });
    }
  });

export type TExpressionValue = z.infer<typeof ZExpressionValue>;
