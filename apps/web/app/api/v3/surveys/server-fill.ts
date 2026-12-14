import { createId } from "@paralleldrive/cuid2";
import type { TCopiedOptionsIssue } from "@formbricks/types/surveys/copied-options";
import {
  applyCopiedOptionsPlan,
  createServerFillBudget,
  planRequestedCopiedOptions,
} from "@formbricks/types/surveys/copied-options-fill";
import {
  type TRowsShownIfIssue,
  applyMatrixRowsShownIfPlan,
  planMatrixRowsShownIf,
} from "@formbricks/types/surveys/matrix-rows-shown-if";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { capInvalidParams } from "@/app/api/v3/lib/invalid-params";
import type { InvalidParam } from "@/app/api/v3/lib/response";

/**
 * What a v3 survey write fills in for the caller from a shorthand (ENG-7264): the copies a new question
 * asks for with `optionsCopiedFrom`, and the row show-ifs a matrix asks for with `rowsShownIf`. One
 * budget per write, shared by both and checked before anything is built: 2 MiB of filled JSON (reached
 * first) and 10,000 filled items, both bounded before the workspace is authorized.
 *
 * Runs on the body as sent, before the schema: a requested fill that cannot happen is reported at the
 * shorthand that asked for it, instead of as the missing options the schema would otherwise blame.
 */
export type TV3SurveyServerFillResult =
  | { ok: true; blocks: unknown[] }
  | { ok: false; invalidParams: InvalidParam[] };

const oneInvalidParam = (issue: TCopiedOptionsIssue | TRowsShownIfIssue): InvalidParam => {
  const name = issue.path.join(".");
  const reason = "reason" in issue ? issue.reason : issue.message;
  if (issue.sourceId === undefined || issue.kind === "invalid_shape") return { name, reason };
  switch (issue.kind) {
    case "missing_source":
      return {
        name,
        reason,
        code: "dangling_reference",
        identifier: issue.sourceId,
        referenceType: "element",
        missingId: issue.sourceId,
      };
    case "later_source":
      return {
        name,
        reason,
        code: "misordered_reference",
        identifier: issue.sourceId,
        referenceType: "element",
      };
    case "fill_limit":
      return { name, reason, code: "limit_exceeded" };
    default:
      return {
        name,
        reason,
        code: "invalid_reference",
        identifier: issue.sourceId,
        referenceType: "element",
      };
  }
};

/**
 * The issues as the 422's `invalid_params`: the list capped and its caller-shaped text clipped by
 * `capInvalidParams`, so a write that names a body-sized id in every new question cannot answer with a
 * body-sized problem (ENG-3384).
 */
const toInvalidParams = (issues: ReadonlyArray<TCopiedOptionsIssue | TRowsShownIfIssue>): InvalidParam[] =>
  capInvalidParams(issues.map(oneInvalidParam), "survey", "survey");

/**
 * The blocks with every server fill applied, or the issues that stop it. `isNew` says which questions
 * this write introduces: every one on create; on PATCH and block edits, those whose id is not stored.
 * Copies fill only new questions (a stored one may have had copies deleted on purpose); `rowsShownIf`
 * is never stored, so every matrix that sends it is expanded.
 */
export function fillV3SurveyBlocks(
  blocks: readonly unknown[],
  {
    isNew,
    createId: mint = createId,
  }: { isNew?: (elementId: string) => boolean; createId?: () => string } = {}
): TV3SurveyServerFillResult {
  const budget = createServerFillBudget();
  // Both plans against the one budget before either builds, so a write that is over budget is refused
  // before any option or row show-if is written, not after the first fill has already built. A row's own
  // shape or a row the source lacks is still found while expanding, after the copies are built; nothing
  // is written in that case either.
  const copiedPlan = planRequestedCopiedOptions(blocks, {
    isNew,
    budget,
    maxChoicesPerElement: V3_REQUEST_ARRAY_MAX_ITEMS,
  });
  if (!copiedPlan.ok) return { ok: false, invalidParams: toInvalidParams(copiedPlan.issues) };
  const rowsPlan = planMatrixRowsShownIf(blocks, { budget });
  if (!rowsPlan.ok) return { ok: false, invalidParams: toInvalidParams(rowsPlan.issues) };

  const withCopies = applyCopiedOptionsPlan(blocks, copiedPlan.plan, mint);
  const applied = applyMatrixRowsShownIfPlan(withCopies, rowsPlan.plans, mint);
  if (!applied.ok) return { ok: false, invalidParams: toInvalidParams(applied.issues) };
  return { ok: true, blocks: applied.blocks };
}
