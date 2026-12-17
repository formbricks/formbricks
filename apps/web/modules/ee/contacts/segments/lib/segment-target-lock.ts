import "server-only";
import { Prisma } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { lockWorkspaceDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import { collectNestedSegmentIds } from "@/modules/ee/contacts/segments/lib/helper";

type TLockedSegment = { id: string; filters: TBaseFilters };

/**
 * Holds `FOR SHARE` the segments of `directoryId` that `filters` nests, and those they nest in turn, one
 * level at a time (a parent before its children, each level in id order), so none of them changes or goes
 * until the commit: a segment write locks its row `FOR UPDATE` and waits. A segment reached twice is locked
 * once, so a cycle ends.
 */
const lockNestedSegmentsForShare = async (
  tx: Prisma.TransactionClient,
  directoryId: string,
  root: TLockedSegment
): Promise<void> => {
  const reached = new Set([root.id]);
  let level = [root];
  while (level.length > 0) {
    const next = [
      ...new Set(level.flatMap((segment) => [...collectNestedSegmentIds(segment.filters)])),
    ].filter((id) => !reached.has(id));
    if (next.length === 0) return;
    for (const id of next) reached.add(id);
    level = await tx.$queryRaw<TLockedSegment[]>`
      SELECT "id", "filters" FROM "Segment"
      WHERE "id" = ANY(${next}::text[]) AND "directoryId" = ${directoryId}
      ORDER BY "id"
      FOR SHARE`;
  }
};

/**
 * ENG-7746, ENG-7798: inside the attach's transaction, before the survey is connected to a saved segment,
 * holds the workspace on the directory the checks used, the segment as a shared segment of it, and every
 * segment its filters nest (`FOR SHARE`), until the commit; then repeats the caller's visibility check
 * ({@link assertActorCanTargetWithSegment}) on the filters as locked. An unlink of the workspace, a delete
 * of the segment, or an edit of its filters or of a segment they nest waits for the commit; one that landed
 * since the checks refuses the attach.
 *
 * Throws `ResourceNotFoundError` when the segment is no longer a shared segment of the workspace's directory
 * (or is hidden from the caller), and the check's `InvalidInputError` when the filters now read a survey the
 * caller can't see. A segment write that locks this segment and then one nesting it can deadlock with this;
 * the caller decides whether to retry or refuse.
 *
 * Used by "Load segment" in the app (`loadNewSegmentInSurvey`) and by a v3 survey PATCH
 * (`lockV3SurveySegmentTarget`).
 */
export async function lockSavedSegmentTarget(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    segmentId,
    directoryId,
    actor,
  }: { workspaceId: string; segmentId: string; directoryId: string; actor: TSurveyActorContext }
): Promise<void> {
  const directory = await lockWorkspaceDirectory(tx, workspaceId);
  const [segment] =
    directory?.id === directoryId
      ? await tx.$queryRaw<TLockedSegment[]>`
          SELECT "id", "filters" FROM "Segment"
          WHERE "id" = ${segmentId} AND "directoryId" = ${directoryId} AND "isPrivate" = false
          FOR SHARE`
      : [];
  if (!segment) throw new ResourceNotFoundError("segment", segmentId);
  await lockNestedSegmentsForShare(tx, directoryId, segment);
  // Through the transaction: the rows are the ones it holds, so no second pool connection is needed.
  await assertActorCanTargetWithSegment(
    actor,
    { id: segment.id, isPrivate: false, filters: segment.filters, surveys: [] },
    workspaceId,
    tx
  );
}
