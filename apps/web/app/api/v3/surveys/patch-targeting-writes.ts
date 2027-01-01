import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { hasUnfinishedShowConditions } from "@formbricks/types/show-conditions";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses, getActionClassesInTransaction } from "@/lib/actionClass/service";
import { isOwnPrivateSegment } from "@/lib/survey/segment-ownership";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import type { TSurveyWriteTransaction } from "@/lib/survey/write-transaction";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { handleTriggerUpdates } from "@/modules/survey/lib/trigger-updates";
import { v3DistributionToScalars } from "./distribution";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { assertV3SurveySegmentTarget } from "./saved-segment-targeting";
import type { TV3SurveyDocument, TV3SurveyTargetingFilters } from "./schemas";
import {
  assertV3OwnSegmentNotNestedElsewhere,
  assertV3SurveyTargetingFilterReferences,
  chargeV3SurveySegmentWrite,
  getV3SurveyTargetingChange,
} from "./targeting";
import { resolveV3SurveyTriggers } from "./triggers";

/**
 * An app survey patch's distribution and targeting, decided before its transaction: the display scalars
 * and triggers it writes onto the survey update, and the targeting write the transaction runs with it.
 */

/**
 * The targeting write a patch performs, run in the survey update's transaction: the filters of the
 * survey's own private segment, or (ENG-7746) connecting the survey to a saved segment. Either way the
 * survey update only lands while the survey is still on `expectedSegmentId`, the segment it was read with.
 */
export type TV3SurveyTargetingWrite =
  | {
      kind: "filters";
      segmentId: string;
      expectedSegmentId: string;
      filters: TV3SurveyTargetingFilters;
      /** The workspace's contact directory the filters were validated against; null without one. */
      directoryId: string | null;
    }
  | {
      kind: "segment";
      segmentId: string;
      directoryId: string;
      expectedSegmentId: string | null;
      /** The survey's own private segment it leaves, deleted once nothing uses or nests it. */
      leavesOwnSegmentId: string | null;
    }
  | {
      /** Leave a segment the survey doesn't own alone for a private segment of its own with `filters`. */
      kind: "detach";
      expectedSegmentId: string;
      filters: TV3SurveyTargetingFilters;
      /** As for `filters`: the write refuses (409) once the workspace's directory differs. */
      directoryId: string | null;
    }
  | {
      /**
       * Move the survey's own private segment, left in its workspace's former contact directory, into the
       * current one with `filters`: the survey stays on it.
       */
      kind: "move";
      segmentId: string;
      expectedSegmentId: string;
      filters: TV3SurveyTargetingFilters;
      /** As for `filters`: the write refuses (409) once the workspace's directory differs. */
      directoryId: string | null;
    };

/**
 * The workspace's contact directory, read before the filters are validated against it (the write holds
 * the workspace on that directory or refuses), and whether the survey's segment is from another one: a
 * survey whose workspace left the segment's directory keeps that segment, so it reaches nobody (ADR 0063).
 */
const readV3SurveySegmentDirectory = async (
  workspaceId: string,
  segmentId: string,
  tx: Prisma.TransactionClient = prisma
): Promise<{ directoryId: string | null; segmentInOtherDirectory: boolean }> => {
  const [segment, directoryId] = await Promise.all([
    tx.segment.findUnique({ where: { id: segmentId }, select: { directoryId: true } }),
    getWorkspaceContactDirectoryId(workspaceId),
  ]);
  return {
    directoryId,
    segmentInOtherDirectory: Boolean(segment?.directoryId) && segment?.directoryId !== directoryId,
  };
};

/**
 * Apply the app-only distribution onto the survey update `data` (display scalars + the triggers diff)
 * and return the targeting write to perform, if targeting actually changed. Trigger ids are
 * validated first so an invalid id fails before any write. The targeting write is RETURNED rather than
 * executed so the caller can run it in the same transaction as the survey update. Entitlement for
 * changed targeting is gated upstream in `patchV3Survey`.
 */
export async function buildV3AppSurveyPatchWrites(params: {
  currentSurvey: TSurvey;
  document: TV3SurveyDocument;
  data: Prisma.SurveyUpdateInput;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  targetingActor: TSurveyActorContext;
  replacesDistribution: boolean;
  transaction: TSurveyWriteTransaction | undefined;
}): Promise<TV3SurveyTargetingWrite | null> {
  const { currentSurvey, document, data, visibleSurveyWhere, replacesDistribution, transaction } = params;
  const distribution = document.distribution;
  if (!distribution) {
    return null;
  }

  const actionClasses = transaction
    ? await getActionClassesInTransaction(transaction.tx, currentSurvey.workspaceId)
    : await getActionClasses(currentSurvey.workspaceId);
  const resolvedTriggers = resolveV3SurveyTriggers(distribution.triggers, actionClasses);

  const { showConditions, finishLater, ...scalars } = v3DistributionToScalars(distribution);
  // A nullable JSON column takes `Prisma.DbNull`, not `null`.
  Object.assign(data, scalars, { finishLater: finishLater ?? Prisma.DbNull });
  // The stored conditions were read without a draft's unfinished rows. A patch that does not send
  // `distribution` keeps them while the survey stays a draft. One that sends it, or that takes the
  // survey live, writes what was validated: a live survey must not keep a row that can never pass.
  // A nullable JSON column takes `Prisma.DbNull`, not `null`, to store "no conditions".
  if (replacesDistribution || document.status !== "draft") {
    // Going live without sending `distribution` would write the cleaned copy: an AND group would lose
    // a row and show to more visitors, and a lone unfinished row would show to everyone. The editor
    // refuses to publish in this state, so the API does too.
    if (!replacesDistribution && hasUnfinishedShowConditions(currentSurvey.showConditions)) {
      throw new V3SurveyReferenceValidationError([
        {
          name: "distribution.showConditions",
          reason: "Finish or remove the unfinished show conditions before publishing",
        },
      ]);
    }
    data.showConditions = showConditions ?? Prisma.DbNull;
  }
  data.triggers = handleTriggerUpdates(resolvedTriggers, currentSurvey.triggers, actionClasses);

  const change = getV3SurveyTargetingChange(currentSurvey, document.targeting);
  if (change.kind === "none") {
    return null;
  }
  if (change.kind === "segment") {
    return await buildV3SurveySegmentTargetWrite(
      currentSurvey,
      change.segmentId,
      data,
      params.targetingActor
    );
  }

  const nextFilters = change.filters;
  const segmentId = currentSurvey.segment?.id;
  // App surveys auto-create a private segment; if one is somehow missing we cannot persist the
  // targeting change. Fail loudly instead of returning 200 while silently dropping the filters.
  if (!segmentId) {
    throw new V3SurveyReferenceValidationError([
      {
        name: "targeting.filters",
        reason: "Cannot apply contact targeting: this app survey has no segment to store filters on.",
      },
    ]);
  }

  const { directoryId, segmentInOtherDirectory } = await readV3SurveySegmentDirectory(
    currentSurvey.workspaceId,
    segmentId,
    transaction?.tx
  );
  const ownsSegment = isOwnPrivateSegment(currentSurvey, segmentId);
  // ENG-7269: only the survey's own private segment carries its targeting. A shared segment is the
  // targeting of every survey on it, so it is written through the segment endpoints, which authorize each
  // of those surveys and audit the segment change — never as a side effect of a survey PATCH. Filters
  // sent to a survey on one move the survey onto a private segment of its own instead (ENG-7746). So do
  // filters sent to a survey on a segment of the directory its workspace left: that segment's filters
  // belong to the other directory and are never rewritten from here; the new segment is the workspace's
  // directory's. The survey's own private segment there is moved instead: it is this survey's targeting
  // alone, and a second one keyed by the survey would collide with it in the workspace.
  if (segmentInOtherDirectory || !ownsSegment) {
    await chargeV3SurveySegmentWrite(currentSurvey.workspaceId);
    // New filters on a new segment: none of the left segment's references counts as already there.
    await assertV3SurveyTargetingFilterReferences(
      currentSurvey.workspaceId,
      nextFilters,
      visibleSurveyWhere,
      transaction?.tx,
      []
    );
    return ownsSegment
      ? { kind: "move", segmentId, expectedSegmentId: segmentId, filters: nextFilters, directoryId }
      : { kind: "detach", expectedSegmentId: segmentId, filters: nextFilters, directoryId };
  }
  // ENG-7269: and no other segment nests it (data from before nesting a private segment was refused).
  await assertV3OwnSegmentNotNestedElsewhere(segmentId, transaction?.tx);

  // Validate attribute-key references on the changed filters before the write (mirrors trigger ids).
  await assertV3SurveyTargetingFilterReferences(
    currentSurvey.workspaceId,
    nextFilters,
    visibleSurveyWhere,
    transaction?.tx,
    currentSurvey.segment?.filters ?? []
  );

  return { kind: "filters", segmentId, expectedSegmentId: segmentId, filters: nextFilters, directoryId };
}

/**
 * ENG-7746: target the survey at a saved segment of its workspace's contact directory, as "Load segment"
 * does in the app. The checks run here; the connect goes onto the survey update's `data`, and the write
 * repeats the directory and segment checks under locks before it lands.
 */
async function buildV3SurveySegmentTargetWrite(
  currentSurvey: TSurvey,
  segmentId: string,
  data: Prisma.SurveyUpdateInput,
  actor: TSurveyActorContext
): Promise<TV3SurveyTargetingWrite> {
  await chargeV3SurveySegmentWrite(currentSurvey.workspaceId);
  const { directoryId } = await assertV3SurveySegmentTarget({
    workspaceId: currentSurvey.workspaceId,
    segmentId,
    actor,
  });
  data.segment = { connect: { id: segmentId } };
  const currentSegment = currentSurvey.segment;
  return {
    kind: "segment",
    segmentId,
    directoryId,
    expectedSegmentId: currentSegment?.id ?? null,
    leavesOwnSegmentId:
      currentSegment && isOwnPrivateSegment(currentSurvey, currentSegment.id) ? currentSegment.id : null,
  };
}
