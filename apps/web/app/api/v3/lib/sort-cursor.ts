import "server-only";
import { z } from "zod";
import { InvalidInputError } from "@formbricks/types/errors";

/**
 * Opaque, sort-bound cursor for v3 lists whose sort column is not (only) a timestamp.
 *
 * `keyset-cursor.ts` is the right tool for a `(timestamp, id)` walk, but its token only carries an ISO
 * datetime, so a list sorted by a text column (a segment title, an attribute-key name) cannot use it.
 * This one carries the sort value as a plain string and keeps the same guarantees: it is bound to the
 * collection (`kind`), the sort order and a fingerprint of the filter set (`computeFilterFingerprint`),
 * and every mismatch or malformed token throws `InvalidInputError` so the parse layer answers 400
 * naming `cursor`.
 *
 * The token is not signed for the reason `keyset-cursor.ts` gives: it grants nothing. Scope and filters
 * are re-derived from the request and authorized before the cursor is read.
 */

const SORT_CURSOR_VERSION = 1 as const;

/** Bounds the token before it reaches `JSON.parse`. */
const MAX_SORT_CURSOR_LENGTH = 2048;

/**
 * Longest sort value a token's schema accepts. Names and titles have no stored maximum, so a value whose
 * token would not fit {@link MAX_SORT_CURSOR_LENGTH} is left out (`value: null`) and the list re-reads it
 * from the row named by `id`: the token stays bounded without capping what can be stored. The token
 * length, not this one, decides: a value of multi-byte characters or JSON-escaped control characters
 * grows several times over once encoded.
 */
export const MAX_SORT_CURSOR_VALUE_LENGTH = 1024;

export type TSortCursor = {
  version: typeof SORT_CURSOR_VERSION;
  kind: string;
  sortBy: string;
  fp: string;
  /**
   * The sort column's value at the last row of the previous page, rendered as a string; `null` when the
   * token carrying it would exceed {@link MAX_SORT_CURSOR_LENGTH}, so it has to be re-read from the row
   * `id`.
   */
  value: string | null;
  id: string;
};

const ZSortCursor = z.strictObject({
  version: z.literal(SORT_CURSOR_VERSION),
  kind: z.string().min(1).max(64),
  sortBy: z.string().min(1).max(64),
  fp: z.string().min(1).max(64),
  value: z.string().max(MAX_SORT_CURSOR_VALUE_LENGTH).nullable(),
  id: z.string().min(1).max(64),
});

/** Fixed field order: decode re-encodes the parsed object and compares, so a re-spelled token is rejected. */
const serialize = (cursor: TSortCursor): string =>
  JSON.stringify({
    version: cursor.version,
    kind: cursor.kind,
    sortBy: cursor.sortBy,
    fp: cursor.fp,
    value: cursor.value,
    id: cursor.id,
  });

export const encodeSortCursor = (cursor: Omit<TSortCursor, "version">): string =>
  Buffer.from(serialize({ ...cursor, version: SORT_CURSOR_VERSION }), "utf8").toString("base64url");

export const decodeSortCursor = (
  raw: string,
  expected: { kind: string; sortBy: string; fp: string }
): TSortCursor => {
  if (raw.length > MAX_SORT_CURSOR_LENGTH) {
    throw new InvalidInputError("The cursor is invalid.");
  }

  let parsed: TSortCursor;
  try {
    parsed = ZSortCursor.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
  } catch {
    throw new InvalidInputError("The cursor is invalid.");
  }

  // `Buffer.from(…, "base64url")` silently drops characters it does not recognise; the round trip is
  // what makes the token a single, stable spelling.
  if (encodeSortCursor(parsed) !== raw) {
    throw new InvalidInputError("The cursor is invalid.");
  }

  if (parsed.kind !== expected.kind) {
    throw new InvalidInputError("The cursor is invalid.");
  }

  if (parsed.sortBy !== expected.sortBy) {
    throw new InvalidInputError("The cursor does not match the requested sort order.");
  }

  if (parsed.fp !== expected.fp) {
    throw new InvalidInputError("The cursor was issued for a different filter set.");
  }

  return parsed;
};

/**
 * Turn `limit + 1` fetched rows into a page and the next cursor. End of collection is decided by
 * whether the extra row existed, never by comparing the page length to `limit`.
 */
export const buildSortCursorPage = <T extends { id: string }>({
  rows,
  limit,
  kind,
  sortBy,
  fp,
  sortValue,
}: {
  rows: readonly T[];
  limit: number;
  kind: string;
  sortBy: string;
  fp: string;
  sortValue: (row: T) => string;
}): { page: T[]; nextCursor: string | null } => {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : [...rows];
  const last = page.at(-1);

  if (!hasMore || !last) {
    return { page, nextCursor: null };
  }

  return {
    page,
    nextCursor: encodeBoundedSortCursor({ kind, sortBy, fp, value: sortValue(last), id: last.id }),
  };
};

/**
 * Encode with the value inline when the token stays within what `decodeSortCursor` accepts, else with
 * `value: null` so the next page re-reads it from the row `id`. Deciding by the encoded length, not the
 * value's character count, keeps every issued token decodable whatever the value's characters are.
 */
const encodeBoundedSortCursor = (
  cursor: Omit<TSortCursor, "version" | "value"> & { value: string }
): string => {
  if (cursor.value.length <= MAX_SORT_CURSOR_VALUE_LENGTH) {
    const inline = encodeSortCursor(cursor);
    if (inline.length <= MAX_SORT_CURSOR_LENGTH) return inline;
  }
  return encodeSortCursor({ ...cursor, value: null });
};

/** Code-unit comparison: locale-independent, so every replica orders (and pages) identically. */
const byCodeUnit = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

type TSortPosition = { value: string; id: string };

/**
 * Sort and page a collection already read whole, for a v3 list over a bounded reference set (a
 * workspace's attribute keys, a caller's workspaces). Rows order by `sortValue`, then `id`, both by
 * code unit, in `direction`; the cursor is the sort-bound kind above, so a page stays correct when
 * the row it names is deleted or renamed between requests. A value too long for the token is re-read
 * from the row it names.
 *
 * Throws `InvalidInputError` for a cursor that is malformed, was issued for another sort or filter set,
 * or names a long-valued row that is gone; the operation answers it with a 400 naming `cursor`.
 * `decodeCursor` replaces the sort-cursor decoding, for a list that still honours an older token.
 */
export const pageBySortCursor = <T extends { id: string }>(
  rows: readonly T[],
  options: {
    limit: number;
    cursor?: string;
    kind: string;
    sortBy: string;
    fp: string;
    sortValue: (row: T) => string;
    direction?: 1 | -1;
    decodeCursor?: (raw: string) => { value: string | null; id: string };
  }
): { page: T[]; nextCursor: string | null; totalCount: number } => {
  const { limit, cursor, kind, sortBy, fp, sortValue, direction = 1 } = options;
  const position = (row: T): TSortPosition => ({ value: sortValue(row), id: row.id });
  const compare = (a: TSortPosition, b: TSortPosition): number =>
    (byCodeUnit(a.value, b.value) || byCodeUnit(a.id, b.id)) * direction;

  const ordered = [...rows].sort((a, b) => compare(position(a), position(b)));

  let remaining = ordered;
  if (cursor) {
    const decoded = options.decodeCursor
      ? options.decodeCursor(cursor)
      : decodeSortCursor(cursor, { kind, sortBy, fp });
    let after: TSortPosition;
    if (decoded.value === null) {
      const anchor = rows.find((row) => row.id === decoded.id);
      if (!anchor) throw new InvalidInputError("The cursor is invalid.");
      after = position(anchor);
    } else {
      after = { value: decoded.value, id: decoded.id };
    }
    remaining = ordered.filter((row) => compare(position(row), after) > 0);
  }

  const { page, nextCursor } = buildSortCursorPage({
    rows: remaining.slice(0, limit + 1),
    limit,
    kind,
    sortBy,
    fp,
    sortValue,
  });
  return { page, nextCursor, totalCount: ordered.length };
};
