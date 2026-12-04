import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import { lockSegmentFilterAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE } from "@/modules/ee/contacts/segments/lib/segment-errors";
import { privateSegmentKey } from "@/modules/ee/contacts/segments/lib/segment-scope";
import { isNestedByAnotherSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import type { TV3SurveyTargetingFilters } from "./schemas";
import { V3SurveyTargetingChangedError, areV3SurveyTargetingFiltersEqual } from "./targeting";

/**
 * A survey's targeting by saved segment (ENG-7746), split from the filter targeting (`targeting.ts`):
 * attaching a survey to a shared segment of its directory, and detaching it to a private segment of its
 * own when a write gives it filters of its own.
 */

const ownSegmentRefusal = (reason: string): V3SurveyReferenceValidationError =>
  new V3SurveyReferenceValidationError([{ name: "targeting.filters", reason }]);

/** The keys an own segment's filters name, held; one deleted since the checks refused as they'd refuse it. */
const lockOwnSegmentAttributeKeys = async (
  tx: Prisma.TransactionClient,
  directoryId: string,
  filters: TV3SurveyTargetingFilters,
  storedFilters: TBaseFilters = []
): Promise<void> => {
  const gone = await lockSegmentFilterAttributeKeys(tx, {
    directoryId,
    filters,
    storedFilters,
    basePath: "targeting.filters",
  });
  if (gone.length === 0) return;
  throw new V3SurveyReferenceValidationError(
    gone.map((ref) => ({
      name: ref.path,
      reason: `Contact attribute key '${ref.value}' was not found in this workspace`,
      code: "invalid_reference",
      identifier: ref.value,
    }))
  );
};

/**
 * ENG-7746: hold the attribute keys a survey's rewrite of its own private segment names, in the caller's
 * transaction, as `detachV3SurveyToOwnSegment` and a v3 segment write hold theirs: a key delete waits and then
 * sees the segment using the key (409), and a key the write adds that was deleted since the request's checks
 * refuses it with their 422. A key `storedFilters` already names stays saveable. A workspace without a
 * contact directory has no keys to hold.
 */
export async function lockV3SurveyOwnSegmentAttributeKeys(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    filters,
    storedFilters,
  }: { workspaceId: string; filters: TV3SurveyTargetingFilters; storedFilters: TBaseFilters }
): Promise<void> {
  const directoryId = (await lockWorkspaceDirectory(tx, workspaceId))?.id ?? null;
  if (directoryId) await lockOwnSegmentAttributeKeys(tx, directoryId, filters, storedFilters);
}

/**
 * ENG-7746: give a survey that leaves a shared segment its own private segment holding `filters`, in the
 * caller's transaction, and return its id; the survey update connects it under its compare-and-set on the
 * segment it left. The shared segment is never written (ENG-7269). The rules of the app's own save
 * (`upsertPrivateSegment`): the private segment keyed by the survey's id in its workspace's directory is
 * reused when it is this survey's alone, and refused when a shared segment or another survey holds that
 * key, or when another segment nests it and the filters would change. A concurrent write to the same key
 * answers 409.
 *
 * The attribute keys `filters` names are held `FOR KEY SHARE` until the commit, as a v3 segment write holds
 * them: a key delete waits and then sees the segment using the key (409), and a key deleted since the
 * request's checks refuses this write with the 422 those checks give.
 */
export async function detachV3SurveyToOwnSegment(
  tx: Prisma.TransactionClient,
  {
    surveyId,
    workspaceId,
    filters,
  }: { surveyId: string; workspaceId: string; filters: TV3SurveyTargetingFilters }
): Promise<string> {
  const directoryId = (await lockWorkspaceDirectory(tx, workspaceId))?.id ?? null;
  // No directory, no keys: no key delete can reach a segment outside one.
  if (directoryId) await lockOwnSegmentAttributeKeys(tx, directoryId, filters);
  const key = privateSegmentKey(workspaceId, directoryId, surveyId);
  const existing = await tx.segment.findUnique({
    where: key,
    select: { id: true, isPrivate: true, filters: true, surveys: { select: { id: true } } },
  });
  if (existing) {
    if (!existing.isPrivate || existing.surveys.some(({ id }) => id !== surveyId)) {
      throw ownSegmentRefusal(
        "This survey's own targeting segment is used by other surveys too, so it can't take these filters. Reset its targeting in the survey editor."
      );
    }
    if (
      !areV3SurveyTargetingFiltersEqual(existing.filters, filters) &&
      (await isNestedByAnotherSegment(existing.id, tx))
    ) {
      throw ownSegmentRefusal(PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE);
    }
  }

  try {
    const segment = await tx.segment.upsert({
      where: { ...key, isPrivate: true, surveys: { every: { id: surveyId } } },
      create: { title: surveyId, isPrivate: true, filters, workspaceId, directoryId },
      update: { filters },
      select: { id: true },
    });
    return segment.id;
  } catch (error) {
    // Another write took the key since the read: a concurrent detach created it, or a survey linked it.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2002" || error.code === "P2025")
    ) {
      throw new V3SurveyTargetingChangedError();
    }
    throw error;
  }
}

const segmentTargetIssue = (segmentId: string, reason: string): V3SurveyReferenceValidationError =>
  new V3SurveyReferenceValidationError([
    { name: "targeting.segmentId", reason, code: "invalid_reference", identifier: segmentId },
  ]);

/** The same refusal for a segment that doesn't exist, belongs to another contact directory, or is hidden. */
const segmentNotInDirectory = (segmentId: string): V3SurveyReferenceValidationError =>
  segmentTargetIssue(segmentId, `Segment '${segmentId}' was not found in this survey's contact directory`);

/**
 * ENG-7746: the checks for targeting a survey at a saved segment, the rules of "Load segment" in the app
 * (`PUT /api/internal/surveys/{surveyId}/segment`). The segment must be one of the contact directory the
 * survey's workspace uses (decision 24) — another directory's, or one that doesn't exist, is not found —
 * and shared: a private segment is another survey's own targeting (ENG-6957). The caller must see every
 * survey its filters read (ENG-6870), the check the app applies, through the same function. The caller
 * already holds `survey.write` on this survey, which is all a survey's own targeting needs (ENG-7269):
 * attaching changes no other survey. Each refusal is a 422 `invalid_reference` on `targeting.segmentId`.
 *
 * Returns the directory checked against; the write repeats the checks under locks
 * ({@link lockV3SurveySegmentTarget}).
 */
export async function assertV3SurveySegmentTarget({
  workspaceId,
  segmentId,
  actor,
}: {
  workspaceId: string;
  segmentId: string;
  actor: TSurveyActorContext;
}): Promise<{ directoryId: string }> {
  const directoryId = await getWorkspaceContactDirectoryId(workspaceId);
  const segment = directoryId
    ? await prisma.segment.findFirst({
        where: { id: segmentId, directoryId },
        select: { id: true, isPrivate: true, filters: true, surveys: { select: { id: true } } },
      })
    : null;
  if (!directoryId || !segment) throw segmentNotInDirectory(segmentId);

  try {
    await assertActorCanTargetWithSegment(
      actor,
      {
        id: segment.id,
        isPrivate: segment.isPrivate,
        filters: segment.filters as TBaseFilters,
        surveys: segment.surveys.map((survey) => survey.id),
      },
      workspaceId
    );
  } catch (error) {
    if (error instanceof ResourceNotFoundError) throw segmentNotInDirectory(segmentId);
    if (error instanceof InvalidInputError) throw segmentTargetIssue(segmentId, error.message);
    throw error;
  }

  if (segment.isPrivate) {
    throw segmentTargetIssue(
      segmentId,
      "A survey can only be targeted at a shared segment; this one is another survey's own targeting"
    );
  }
  return { directoryId };
}

/**
 * ENG-7746: inside the write's transaction, holds the workspace on the directory the checks used and the
 * segment as a shared segment of it, until the survey is connected. An unlink of the workspace, or a delete
 * of the segment, waits for the commit; one that landed since the checks refuses the write the same way.
 */
export async function lockV3SurveySegmentTarget(
  tx: Prisma.TransactionClient,
  { workspaceId, segmentId, directoryId }: { workspaceId: string; segmentId: string; directoryId: string }
): Promise<void> {
  const directory = await lockWorkspaceDirectory(tx, workspaceId);
  const segment =
    directory?.id === directoryId
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Segment"
          WHERE "id" = ${segmentId} AND "directoryId" = ${directoryId} AND "isPrivate" = false
          FOR SHARE`
      : [];
  if (segment.length === 0) throw segmentNotInDirectory(segmentId);
}
