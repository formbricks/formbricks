import type { TDynamicLogicFieldValue } from "./logic";

/**
 * Set value expressions (ENG-6935, ADR 0030): a formula such as `round(q1 + q2 * 2)` stored as a tree,
 * never as text, so the survey bundle only walks nodes and needs no parser (CSP: no `eval`).
 *
 * Every operation is one node kind, `{ type: "call", fn, args }`. Leaves reuse the condition operands
 * (`element`, `variable`, `hiddenField`, `reserved`) plus a fixed `static` number or text. Nodes carry
 * no ids; the editor renders and parses the text form.
 *
 * This module holds the shape only: the function catalogue, the argument counts and the tree limits,
 * which hold whatever survey the tree sits in. Whether a leaf exists and whether the types fit is
 * survey-dependent and lives in `expression-types.ts`; evaluation lives in `expression-evaluation.ts`.
 *
 * Split from `./expressions`, which holds the schemas and re-exports the public part of this one, so the survey renderer
 * can import it without bundling zod (ENG-7995). Keep it zod-free.
 */

export const EXPRESSION_FUNCTIONS = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "round",
  "min",
  "max",
  "abs",
  "ifEmpty",
  "concat",
  "now",
  "daysBetween",
] as const;

export type TExpressionFunction = (typeof EXPRESSION_FUNCTIONS)[number];

/** Input limits (CODING_STANDARDS "Input Limits", grill D6). */
export const EXPRESSION_MAX_DEPTH = 12;
const DEPTH_MESSAGE_TEXT = `Expression: nested deeper than ${String(EXPRESSION_MAX_DEPTH)} levels`;
export const EXPRESSION_MAX_NODES = 200;
const NODES_MESSAGE_TEXT = `Expression: more than ${String(EXPRESSION_MAX_NODES)} nodes`;
/** The most arguments a variadic function (`add`, `multiply`, `min`, `max`, `concat`) takes. */
export const EXPRESSION_MAX_ARGS = 50;
export const EXPRESSION_MAX_STATIC_TEXT_LENGTH = 5000;
/** `round`'s optional second argument: how many decimals, as a fixed whole number. */
export const EXPRESSION_MAX_ROUND_DECIMALS = 10;

/** How many arguments each function takes. */
export const EXPRESSION_FUNCTION_ARITY: Record<TExpressionFunction, { min: number; max: number }> = {
  add: { min: 2, max: EXPRESSION_MAX_ARGS },
  subtract: { min: 2, max: 2 },
  multiply: { min: 2, max: EXPRESSION_MAX_ARGS },
  divide: { min: 2, max: 2 },
  round: { min: 1, max: 2 },
  min: { min: 2, max: EXPRESSION_MAX_ARGS },
  max: { min: 2, max: EXPRESSION_MAX_ARGS },
  abs: { min: 1, max: 1 },
  ifEmpty: { min: 2, max: 2 },
  concat: { min: 2, max: EXPRESSION_MAX_ARGS },
  now: { min: 0, max: 0 },
  daysBetween: { min: 2, max: 2 },
};

export type TExpressionStatic = { type: "static"; value: number | string };
export type TExpressionLeaf = TExpressionStatic | TDynamicLogicFieldValue;
export type TExpressionCall = { type: "call"; fn: TExpressionFunction; args: TExpression[] };
export type TExpression = TExpressionLeaf | TExpressionCall;

type TPath = (string | number)[];

/**
 * Whether an expression reads a reference anywhere in its tree, e.g. `{ type: "element", value: id }`.
 * What "is this question or field used in logic" asks before it lets someone delete it.
 */
export const expressionReferences = (
  expression: TExpression,
  type: "element" | "variable" | "hiddenField" | "reserved",
  value: string
): boolean =>
  expression.type === "call"
    ? expression.args.some((arg) => expressionReferences(arg, type, value))
    : expression.type === type && expression.value === value;

/**
 * The tree limits, checked once over the whole tree. Depth is reported on the first node past it and
 * the node count on the root, each with its path, so a caller sees exactly where the tree goes too far.
 */
export const getExpressionLimitIssues = (expression: TExpression): { path: TPath; message: string }[] => {
  const issues: { path: TPath; message: string }[] = [];
  let nodes = 0;
  let depthReported = false;

  const walk = (node: TExpression, depth: number, path: TPath): void => {
    nodes += 1;
    if (depth > EXPRESSION_MAX_DEPTH) {
      if (!depthReported) {
        issues.push({
          path,
          message: DEPTH_MESSAGE_TEXT,
        });
        depthReported = true;
      }
      return;
    }
    if (node.type === "call") {
      node.args.forEach((arg, idx) => walk(arg, depth + 1, [...path, "args", idx]));
    }
  };

  walk(expression, 1, []);

  if (nodes > EXPRESSION_MAX_NODES) {
    issues.push({ path: [], message: NODES_MESSAGE_TEXT });
  }
  return issues;
};

/** Why a raw tree is refused before it is parsed, with the path the issue is reported at. */
type TUnparsedLimitViolation = { path: TPath; message: string };

/**
 * The first limit a raw (unparsed) tree breaks, or `undefined`: the first node past the depth limit, at
 * its path, else the node count, at the root, once the walk runs out of its node budget. Walks no
 * deeper than the depth limit and no more nodes than the node limit, so a hostile tree (thousands of
 * levels, or a wide prefix hiding a deep tail) is refused before the recursive schema descends into
 * it: a 400 at its path, never a stack overflow.
 */
export const findUnparsedLimitViolation = (root: unknown): TUnparsedLimitViolation | undefined => {
  let visited = 0;
  const walk = (value: unknown, depth: number, path: TPath): TPath | undefined => {
    visited += 1;
    if (depth > EXPRESSION_MAX_DEPTH) return path;
    if (visited > EXPRESSION_MAX_NODES) return undefined;
    if (typeof value !== "object" || value === null) return undefined;
    const node = value as { type?: unknown; args?: unknown };
    if (node.type !== "call" || !Array.isArray(node.args)) return undefined;
    for (const [idx, arg] of node.args.entries()) {
      const found = walk(arg, depth + 1, [...path, "args", idx]);
      if (found) return found;
      if (visited > EXPRESSION_MAX_NODES) return undefined;
    }
    return undefined;
  };
  const tooDeepPath = walk(root, 1, []);
  if (tooDeepPath) return { path: tooDeepPath, message: DEPTH_MESSAGE_TEXT };
  // The budget ran out before the walk was done: what it didn't see may be thousands of levels deep.
  if (visited > EXPRESSION_MAX_NODES) return { path: [], message: NODES_MESSAGE_TEXT };
  return undefined;
};

/**
 * Whether a raw tree goes past the depth or the node limit. The survey refinements still see a tree
 * the schema refused (the issue is already reported); their recursive checks skip it rather than
 * descend into it.
 */
export const isExpressionOverLimits = (expression: unknown): boolean =>
  findUnparsedLimitViolation(expression) !== undefined;
