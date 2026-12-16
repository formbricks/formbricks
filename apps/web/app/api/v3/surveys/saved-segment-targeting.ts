import "server-only";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { isDeadlockError } from "@/lib/utils/prisma-deadlock";
import {
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import { lockSegmentFilterAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { collectNestedSegmentIds } from "@/modules/ee/contacts/segments/lib/helper";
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

export const OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE =
  "A targeting segment for this survey already exists in the workspace's contact directory";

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
 * Holds the workspace on the contact directory its filters were validated against (`expectedDirectoryId`),
 * or refuses the write (409) when the workspace was linked, unlinked or moved since: a write that went on
 * would skip the key locks, or store filters of one directory in another. Both null (no directory then,
 * none now) holds nothing and goes on.
 */
const lockExpectedWorkspaceDirectory = async (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  expectedDirectoryId: string | null
): Promise<void> => {
  const directoryId = (await lockWorkspaceDirectory(tx, workspaceId))?.id ?? null;
  if (directoryId !== expectedDirectoryId) throw new V3SurveyTargetingChangedError();
};

/**
 * ENG-7746: hold the attribute keys a survey's rewrite of its own private segment names, in the caller's
 * transaction, as `detachV3SurveyToOwnSegment` and a v3 segment write hold theirs: a key delete waits and then
 * sees the segment using the key (409), and a key the write adds that was deleted since the request's checks
 * refuses it with their 422. A key `storedFilters` already names stays saveable. A workspace without a
 * contact directory has no keys to hold. `directoryId` is the directory the filters were validated against;
 * the write refuses (409) when the workspace's differs by now.
 */
export async function lockV3SurveyOwnSegmentAttributeKeys(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    directoryId,
    filters,
    storedFilters,
  }: {
    workspaceId: string;
    directoryId: string | null;
    filters: TV3SurveyTargetingFilters;
    storedFilters: TBaseFilters;
  }
): Promise<void> {
  await lockExpectedWorkspaceDirectory(tx, workspaceId, directoryId);
  if (directoryId) await lockOwnSegmentAttributeKeys(tx, directoryId, filters, storedFilters);
}

/**
 * ENG-7746: give a survey that leaves a shared segment its own private segment holding `filters`, in the
 * caller's transaction, and return its id; the survey update connects it under its compare-and-set on the
 * segment it left. The shared segment is never written (ENG-7269). The rules of the app's own save
 * (`upsertPrivateSegment`): the private segment keyed by the survey's id in its workspace's directory is
 * reused when it is this survey's alone, and refused when a shared segment or another survey holds that
 * key, or when another segment nests it and the filters would change. A concurrent write to the same key
 * answers 409, as does a workspace whose directory is no longer `directoryId`, the one the filters were
 * validated against.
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
    directoryId,
    filters,
  }: {
    surveyId: string;
    workspaceId: string;
    directoryId: string | null;
    filters: TV3SurveyTargetingFilters;
  }
): Promise<string> {
  await lockExpectedWorkspaceDirectory(tx, workspaceId, directoryId);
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
      isPrismaKnownRequestError(
        error,
        PrismaErrorType.UniqueConstraintViolation,
        PrismaErrorType.RecordNotFound
      )
    ) {
      throw new V3SurveyTargetingChangedError();
    }
    throw error;
  }
}

/**
 * ENG-7746: move a survey's own private segment, left in the contact directory its workspace no longer
 * uses, into the workspace's directory (`directoryId`, null without one) with `filters`, in the caller's
 * transaction. The segment is the survey's targeting alone, so it follows the survey; a second private
 * segment keyed by the survey's id would collide with this one in the workspace. Refused while another
 * segment nests it (that segment stays in the left directory and would lose a nested segment) or another
 * survey uses it; a concurrent change answers 409, as does a workspace whose directory is no longer
 * `directoryId`. The segment row is locked first, so a segment write that nests it waits or sees the move.
 */
export async function moveV3SurveyOwnSegment(
  tx: Prisma.TransactionClient,
  {
    surveyId,
    segmentId,
    workspaceId,
    directoryId,
    filters,
  }: {
    surveyId: string;
    segmentId: string;
    workspaceId: string;
    directoryId: string | null;
    filters: TV3SurveyTargetingFilters;
  }
): Promise<void> {
  await lockExpectedWorkspaceDirectory(tx, workspaceId, directoryId);
  if (directoryId) await lockOwnSegmentAttributeKeys(tx, directoryId, filters);
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Segment" WHERE "id" = ${segmentId} FOR UPDATE`;
  if (locked.length === 0) throw new V3SurveyTargetingChangedError();
  if (await isNestedByAnotherSegment(segmentId, tx)) {
    throw ownSegmentRefusal(PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE);
  }

  try {
    const { count } = await tx.segment.updateMany({
      where: { id: segmentId, workspaceId, isPrivate: true, surveys: { every: { id: surveyId } } },
      data: { directoryId, filters },
    });
    if (count === 0) throw new V3SurveyTargetingChangedError();
  } catch (error) {
    // A private segment keyed by the survey's id already sits in the new directory: lasting, so not a
    // "changed concurrently" 409 a retry would clear.
    if (isUniqueConstraintError(error)) {
      throw ownSegmentRefusal(OWN_SEGMENT_TAKEN_IN_DIRECTORY_MESSAGE);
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
 * The rule of {@link assertV3SurveySegmentTarget} on a segment as read: the caller must see every survey its
 * filters read (ENG-6870), through the app's function, each refusal the 422 on `targeting.segmentId`.
 */
const assertActorMayTargetWith = async (
  actor: TSurveyActorContext,
  segment: { id: string; isPrivate: boolean; filters: TBaseFilters; surveys: string[] },
  workspaceId: string,
  client?: Prisma.TransactionClient
): Promise<void> => {
  try {
    await assertActorCanTargetWithSegment(actor, segment, workspaceId, client);
  } catch (error) {
    if (error instanceof ResourceNotFoundError) throw segmentNotInDirectory(segment.id);
    if (error instanceof InvalidInputError) throw segmentTargetIssue(segment.id, error.message);
    throw error;
  }
};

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

  await assertActorMayTargetWith(
    actor,
    {
      id: segment.id,
      isPrivate: segment.isPrivate,
      filters: segment.filters as TBaseFilters,
      surveys: segment.surveys.map((survey) => survey.id),
    },
    workspaceId
  );

  if (segment.isPrivate) {
    throw segmentTargetIssue(
      segmentId,
      "A survey can only be targeted at a shared segment; this one is another survey's own targeting"
    );
  }
  return { directoryId };
}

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
 * ENG-7746: inside the write's transaction, holds the workspace on the directory the checks used, the
 * segment as a shared segment of it, and every segment its filters nest (`FOR SHARE`), until the survey is
 * connected; then repeats the caller's visibility check on the filters as locked. An unlink of the
 * workspace, a delete of the segment, or an edit of its filters or of a segment they nest, waits for the
 * commit; one that landed since the checks refuses the write the same way (a filter edit that now reads a
 * survey hidden from the caller: the 422 the checks give). The re-check reads through the pool, not `tx`:
 * the rows it reads are the ones held here, so no write can change them before the commit.
 *
 * A segment write that locks this segment and then one nesting it can deadlock with this; that is a 409.
 */
export async function lockV3SurveySegmentTarget(
  tx: Prisma.TransactionClient,
  {
    workspaceId,
    segmentId,
    directoryId,
    actor,
  }: { workspaceId: string; segmentId: string; directoryId: string; actor: TSurveyActorContext }
): Promise<void> {
  const directory = await lockWorkspaceDirectory(tx, workspaceId);
  try {
    const [segment] =
      directory?.id === directoryId
        ? await tx.$queryRaw<TLockedSegment[]>`
            SELECT "id", "filters" FROM "Segment"
            WHERE "id" = ${segmentId} AND "directoryId" = ${directoryId} AND "isPrivate" = false
            FOR SHARE`
        : [];
    if (!segment) throw segmentNotInDirectory(segmentId);
    await lockNestedSegmentsForShare(tx, directoryId, segment);
    // Through the transaction: the rows are the ones it holds, so no second pool connection is needed.
    await assertActorMayTargetWith(
      actor,
      { id: segment.id, isPrivate: false, filters: segment.filters, surveys: [] },
      workspaceId,
      tx
    );
  } catch (error) {
    if (isDeadlockError(error)) throw new V3SurveyTargetingChangedError();
    throw error;
  }
}
