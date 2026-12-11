import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import {
  type TV3TargetingFilterReference,
  collectV3TargetingFilterReferences,
} from "@/app/api/v3/surveys/targeting-references";

/**
 * ENG-7746: which segments use a contact attribute key, and the lock that keeps that answer true until a
 * key delete commits.
 *
 * A segment filter names an attribute by its `key` (`root: { type: "attribute", contactAttributeKey }`), so
 * deleting the key silently changes what every segment that names it matches, a survey's own targeting
 * included (`searchForAttributeKeyInSegment` is the same rule over one parsed tree). Matched in Postgres
 * over every segment of the directory, shared and private, whichever workspace made them: no filter tree
 * is read into memory, and the `directoryId` index scopes the scan.
 *
 * The two sides lock the key row: the delete holds it `FOR UPDATE` before it looks for uses, and a segment
 * write that adds a key to its filters holds the key `FOR KEY SHARE` ({@link lockDirectoryAttributeKeys})
 * before it stores them. Whichever comes second waits: a delete then sees the committed segment and is
 * refused, and a segment write sees the key gone. Neither side locks the other's rows, so the order of
 * these locks after the directory and workspace (`lockWorkspaceDirectory`) can't deadlock.
 */

// `strict`, as `NESTS_SEGMENT_PATH` (segments.ts): lax mode would unwrap arrays in the comparison and count
// `contactAttributeKey: ["…"]` as a use, which evaluation does not.
const USES_ATTRIBUTE_KEY_PATH = 'strict $.** ? (@.type == "attribute" && @.contactAttributeKey == $key)';

/** How many shared segments a refusal names; the counts cover the rest. */
export const ATTRIBUTE_KEY_USE_NAMED_SEGMENTS_MAX = 20;

export type TAttributeKeySegmentUse = {
  /** Up to {@link ATTRIBUTE_KEY_USE_NAMED_SEGMENTS_MAX} shared segments using the key, by title. */
  segments: { id: string; title: string }[];
  /** Every shared segment of the directory using the key. */
  segmentCount: number;
  /**
   * The private segments using the key: each is one survey's own targeting, titled by the survey's id, so
   * it is counted, never named (it may be a survey of a workspace the caller can't read).
   */
  surveyTargetingCount: number;
};

type TUseRow = { id: string; title: string; isPrivate: boolean; shared: bigint; private: bigint };

/**
 * The segments of `directoryId` whose filters name `key`, or null when none does. Run it in the
 * transaction that deletes the key, after locking the key row.
 */
export const findSegmentsUsingAttributeKey = async (
  tx: Prisma.TransactionClient,
  directoryId: string,
  key: string
): Promise<TAttributeKeySegmentUse | null> => {
  const rows = await tx.$queryRaw<TUseRow[]>`
    SELECT "id", "title", "isPrivate",
      COUNT(*) FILTER (WHERE NOT "isPrivate") OVER () AS "shared",
      COUNT(*) FILTER (WHERE "isPrivate") OVER () AS "private"
    FROM "Segment"
    WHERE "directoryId" = ${directoryId}
      AND jsonb_path_exists("filters", ${USES_ATTRIBUTE_KEY_PATH}::jsonpath, jsonb_build_object('key', ${key}::text))
    ORDER BY "isPrivate", "title", "id"
    LIMIT ${ATTRIBUTE_KEY_USE_NAMED_SEGMENTS_MAX}`;
  const [first] = rows;
  if (!first) return null;
  return {
    segments: rows.filter((row) => !row.isPrivate).map(({ id, title }) => ({ id, title })),
    segmentCount: Number(first.shared),
    surveyTargetingCount: Number(first.private),
  };
};

/**
 * Holds the keys of `directoryId` among `keys` `FOR KEY SHARE` until the caller's transaction ends, so a
 * key delete waits for a segment write that names the key (or the write sees the key already gone).
 * Renames still go through: they don't conflict with this lock. Returns the keys that exist.
 */
export const lockDirectoryAttributeKeys = async (
  tx: Prisma.TransactionClient,
  directoryId: string,
  keys: readonly string[]
): Promise<Set<string>> => {
  if (keys.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ key: string }[]>`
    SELECT "key" FROM "ContactAttributeKey"
    WHERE "directoryId" = ${directoryId} AND "key" = ANY(${[...new Set(keys)]}::text[])
    ORDER BY "key"
    FOR KEY SHARE`;
  return new Set(rows.map(({ key }) => key));
};

/**
 * The segment-write side of the lock, for a write that stores `filters` over `storedFilters` (none for a
 * new segment) in `tx`: holds every attribute key of `directoryId` the filters name (an `attribute` filter's
 * key, or `userId` for a person filter, as the targeting checks read the tree) through
 * {@link lockDirectoryAttributeKeys}, and returns the references to keys the write adds that the directory
 * doesn't have (a key deleted since the caller's checks), each with its path under `basePath`. The caller
 * refuses the write when any come back. A key the stored filters already name stays saveable, gone or not,
 * as the app keeps it; it is still held when present, so a delete can't land between this write and a
 * concurrent one that dropped it.
 */
export const lockSegmentFilterAttributeKeys = async (
  tx: Prisma.TransactionClient,
  {
    directoryId,
    filters,
    storedFilters = [],
    basePath = "filters",
  }: { directoryId: string; filters: TBaseFilters; storedFilters?: TBaseFilters; basePath?: string }
): Promise<TV3TargetingFilterReference[]> => {
  const attributeKeyRefs = (tree: TBaseFilters, path: string) =>
    collectV3TargetingFilterReferences(tree, path).filter((ref) => ref.kind === "attributeKey");
  const named = attributeKeyRefs(filters, basePath);
  if (named.length === 0) return [];
  const present = await lockDirectoryAttributeKeys(
    tx,
    directoryId,
    named.map((ref) => ref.value)
  );
  const stored = new Set(attributeKeyRefs(storedFilters, basePath).map((ref) => ref.value));
  return named.filter((ref) => !present.has(ref.value) && !stored.has(ref.value));
};

/**
 * The filters `segmentId` stores, read under a `FOR NO KEY UPDATE` lock on its row held until the commit;
 * none when the row is gone. NO KEY UPDATE waits for and blocks the segment's other writers, but not the
 * key-share lock a survey's foreign key takes when a save points the survey at the segment: a save holding
 * the survey's row while this write connects it would otherwise deadlock with it. A write that also
 * changes the title still takes the row `FOR UPDATE` at its own UPDATE (the title is in unique indexes),
 * so that narrower case can still deadlock; Postgres then aborts one side. A write that exempts keys its
 * segment already names takes them from here, not from a read before its transaction: a save that dropped
 * a key and a delete of it could both commit in between, and the stale read would then let this write
 * store the gone key again.
 */
const lockStoredSegmentFilters = async (
  tx: Prisma.TransactionClient,
  segmentId: string
): Promise<TBaseFilters> => {
  const [row] = await tx.$queryRaw<{ filters: TBaseFilters }[]>`
    SELECT "filters" FROM "Segment" WHERE "id" = ${segmentId} FOR NO KEY UPDATE`;
  return row?.filters ?? [];
};

/**
 * {@link lockSegmentFilterAttributeKeys} for the app's segment writes (`createSegment`, `updateSegment`):
 * a key the write adds that is gone refuses it with `InvalidInputError`, which the internal routes answer 422.
 * `segmentId` is the segment the write rewrites (none for a new one): its row is locked first and its stored
 * filters read under that lock (the segment row, then the keys, as the v3 segment update locks them).
 */
export const holdSegmentFilterAttributeKeys = async (
  tx: Prisma.TransactionClient,
  { directoryId, filters, segmentId }: { directoryId: string; filters: TBaseFilters; segmentId?: string }
): Promise<void> => {
  const storedFilters = segmentId ? await lockStoredSegmentFilters(tx, segmentId) : [];
  const [gone] = await lockSegmentFilterAttributeKeys(tx, { directoryId, filters, storedFilters });
  if (gone) {
    throw new InvalidInputError(
      `Contact attribute key '${gone.value}' was not found in this contact directory`
    );
  }
};
