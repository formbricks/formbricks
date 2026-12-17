import "server-only";
import { prisma } from "@formbricks/database";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { V3SurveyEmbeddedFieldsError } from "./embedded-fields";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { V3SurveyTargetingChangedError } from "./targeting";

/**
 * What a v3 survey patch reports when it can't land: its precondition (ENG-3069), the errors a stale,
 * archived or invalid stored survey raise, and how an UPDATE that matched no row is told apart.
 */

/**
 * Optimistic-concurrency precondition (ENG-3069): the `updatedAt` the caller last read.
 * Enforced as a compare-and-set in the UPDATE's own `where`, so there is no read-then-write window.
 */
export type TV3SurveyWritePrecondition = { expectedUpdatedAt: Date };

/**
 * ENG-3070: the *stored* survey does not satisfy the v3 document contract, so the request was never
 * evaluated. Distinct from a reference-validation failure because the fix is to repair the survey,
 * not the payload — and because reporting it as `invalid_params` on request paths misattributes it.
 */
export class V3SurveyStoredDocumentError extends Error {
  constructor(readonly invalidParams: InvalidParam[]) {
    super("Stored survey does not satisfy the v3 survey document contract");
    this.name = "V3SurveyStoredDocumentError";
  }
}

export class V3SurveyStaleError extends Error {
  constructor(
    readonly expectedUpdatedAt: Date,
    readonly currentUpdatedAt: Date,
    /** Whether the early read caught it, or the compare-and-set did. Useful for judging real races. */
    readonly detectedAt: "read" | "write"
  ) {
    super("Survey was modified since it was last read");
    this.name = "V3SurveyStaleError";
  }
}

/** The survey was archived between the authorized read and the write. Same 422 as the pre-write guard. */
export class V3SurveyArchivedError extends Error {
  constructor() {
    super("Survey is archived");
    this.name = "V3SurveyArchivedError";
  }
}

/**
 * ENG-7670: the patch sent back the kit the survey had when it was read, but another save moved the survey
 * to another kit before this write. The request was fine, so the v3 layer answers 409 and the caller
 * re-reads and retries: answering 200 would report the kit it asked for as kept while the other one stays.
 */
export class V3SurveyBrandKitChangedError extends Error {
  constructor() {
    super("The survey's brand kit changed since it was read. Re-read the survey and retry.");
    this.name = "V3SurveyBrandKitChangedError";
  }
}

/**
 * Throw when the caller's precondition no longer matches the stored survey.
 *
 * Exported because the no-write paths need it too. RFC 9110 evaluates a precondition *before* the
 * method, so an outcome that happens to be a no-op does not excuse a stale caller: reordering blocks
 * into the order they already hold must still fail, or a caller whose view of the survey is out of
 * date gets a 200 that reads as confirmation.
 */
export function assertV3SurveyPrecondition(
  currentSurvey: { updatedAt: Date },
  precondition: TV3SurveyWritePrecondition | undefined
): void {
  if (precondition && currentSurvey.updatedAt.getTime() !== precondition.expectedUpdatedAt.getTime()) {
    throw new V3SurveyStaleError(precondition.expectedUpdatedAt, currentSurvey.updatedAt, "read");
  }
}

/**
 * A P2025 from the survey UPDATE means the row no longer matched its `where`: the survey is gone or being
 * deleted, it was archived under us, or — under a precondition, or for a targeting write (`expectedSegmentId`), which also
 * matches the `updatedAt` and segment as read — it moved on. One cheap re-read tells them apart.
 * Scoped by workspace even though the caller is already authorized for this id — an unscoped
 * findUnique-by-id is the shape that gets copy-pasted somewhere it is not safe.
 */
export async function resolveUpdateMiss(
  currentSurvey: TSurvey,
  precondition: TV3SurveyWritePrecondition | undefined,
  cause: Error,
  expectedSegmentId?: string | null,
  expectedBrandKitId?: string | null
): Promise<Error> {
  const row = await prisma.survey.findFirst({
    where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
    select: { updatedAt: true, archivedAt: true, purgingAt: true },
  });

  // A survey being deleted (`purgingAt` set) is as good as gone: its rows already go in batches.
  if (!row || row.purgingAt) {
    return new ResourceNotFoundError("Survey", currentSurvey.id);
  }
  if (row.archivedAt) {
    return new V3SurveyArchivedError();
  }
  if (precondition) {
    return new V3SurveyStaleError(precondition.expectedUpdatedAt, row.updatedAt, "write");
  }
  // A targeting write also matched the survey's `updatedAt` and segment as read: the segment moved, or
  // another write landed in between (a rename, or a move away and back to the same segment). Either way
  // the targeting it reports is not what the survey has.
  if (expectedSegmentId !== undefined) {
    return new V3SurveyTargetingChangedError();
  }
  // ENG-7670: the survey kept its kit only while it still had the one the patch sent back.
  if (expectedBrandKitId !== undefined) {
    return new V3SurveyBrandKitChangedError();
  }

  // Live, unarchived, unconditional — and the UPDATE still missed it. Not a state this code can explain.
  return new DatabaseError(cause.message);
}

/** The error a failed `prepareV3SurveyPatchInput` maps to, by where the invalid input came from. */
export function toV3SurveyPreparationError(
  origin: "request" | "storedSurvey" | "embeddedFields" | undefined,
  invalidParams: InvalidParam[]
): Error {
  if (origin === "storedSurvey") return new V3SurveyStoredDocumentError(invalidParams);
  if (origin === "embeddedFields") return new V3SurveyEmbeddedFieldsError(invalidParams);
  return new V3SurveyReferenceValidationError(invalidParams);
}
