import "server-only";
import type { Prisma } from "@formbricks/database/prisma";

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
