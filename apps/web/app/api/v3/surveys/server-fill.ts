import { createId } from "@paralleldrive/cuid2";
import {
  type TCopiedOptionsIssue,
  createServerFillBudget,
  fillRequestedCopiedOptions,
} from "@formbricks/types/surveys/copied-options";
import type { InvalidParam } from "@/app/api/v3/lib/response";

/**
 * What a v3 survey write fills in for the caller from a shorthand (ENG-7264): the copies a new question
 * asks for with `optionsCopiedFrom`. One budget per write, checked before anything is built.
 *
 * Runs on the body as sent, before the schema: a requested fill that cannot happen is reported at the
 * shorthand that asked for it, instead of as the missing options the schema would otherwise blame.
 */
export type TV3SurveyServerFillResult =
  | { ok: true; blocks: unknown[] }
  | { ok: false; invalidParams: InvalidParam[] };

const toInvalidParam = (issue: TCopiedOptionsIssue): InvalidParam => {
  const name = issue.path.join(".");
  const reason = issue.message.replace("Copied options: ", "");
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
    case "self_source":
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
 * The blocks with every server fill applied, or the issues that stop it. `isNew` says which questions
 * this write introduces: every one on create; on PATCH and block edits, those whose id is not stored.
 */
export function fillV3SurveyBlocks(
  blocks: readonly unknown[],
  { isNew }: { isNew?: (elementId: string) => boolean } = {}
): TV3SurveyServerFillResult {
  const budget = createServerFillBudget();
  const copied = fillRequestedCopiedOptions(blocks, { createId, isNew, budget });
  if (!copied.ok) return { ok: false, invalidParams: copied.issues.map(toInvalidParam) };
  return { ok: true, blocks: copied.blocks };
}
