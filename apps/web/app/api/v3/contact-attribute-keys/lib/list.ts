import "server-only";
import type { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { InvalidInputError } from "@formbricks/types/errors";
import { computeFilterFingerprint } from "@/app/api/v3/lib/keyset-cursor";
import { decodeSortCursor, pageBySortCursor } from "@/app/api/v3/lib/sort-cursor";
import type { TV3ContactAttributeKeysListQuery } from "./parse-v3-contact-attribute-keys-list-query";

/**
 * Filtering, sorting and cursor paging for the contact-attribute-key list.
 *
 * In memory, like the original endpoint (`paginateByIdCursor`): attribute keys are a bounded reference
 * collection the codebase already reads whole (`getContactAttributeKeysOfDirectory`).
 * The cursor is the sort-bound kind from `sort-cursor.ts` — it carries the last row's sort value as
 * well as its id, so a page stays correct when that row is deleted or renamed between requests.
 */

export const CONTACT_ATTRIBUTE_KEYS_CURSOR_KIND = "contact-attribute-keys";

/** A key as the directory read returns it: no workspace, since a key belongs to the directory. */
export type TV3ContactAttributeKeyRow = Omit<TContactAttributeKey, "workspaceId">;

type TSortSpec = { value: (key: TV3ContactAttributeKeyRow) => string; direction: 1 | -1 };

/**
 * `name` sorts by what the Attributes table displays (`name ?? key`), case-folded. Timestamps sort by
 * their ISO string, which orders exactly like the instant. Ties always break on `id` in the same
 * direction, so the order is total.
 */
const SORTS: Record<TV3ContactAttributeKeysListQuery["sortBy"], TSortSpec> = {
  id: { value: (key) => key.id, direction: 1 },
  name: { value: (key) => (key.name ?? key.key).toLowerCase(), direction: 1 },
  createdAt: { value: (key) => key.createdAt.toISOString(), direction: 1 },
  "-createdAt": { value: (key) => key.createdAt.toISOString(), direction: -1 },
  updatedAt: { value: (key) => key.updatedAt.toISOString(), direction: 1 },
  "-updatedAt": { value: (key) => key.updatedAt.toISOString(), direction: -1 },
};

export const matchesContactAttributeKeyFilters = (
  key: TV3ContactAttributeKeyRow,
  query: Pick<TV3ContactAttributeKeysListQuery, "search" | "dataTypeIn" | "typeIn">
): boolean => {
  if (query.dataTypeIn && !query.dataTypeIn.includes(key.dataType)) return false;
  if (query.typeIn && !query.typeIn.includes(key.type)) return false;
  if (query.search) {
    const needle = query.search.toLowerCase();
    const haystacks = [key.key, key.name, key.description];
    if (!haystacks.some((value) => value?.toLowerCase().includes(needle))) return false;
  }
  return true;
};

export const computeContactAttributeKeysFingerprint = (
  contactDirectoryId: string,
  query: Pick<TV3ContactAttributeKeysListQuery, "search" | "dataTypeIn" | "typeIn">
): string =>
  computeFilterFingerprint({
    contactDirectoryId,
    search: query.search,
    dataTypeIn: query.dataTypeIn,
    typeIn: query.typeIn,
  });

/**
 * The original endpoint's cursor was the bare base64url id of the last row. It is still honoured for
 * the default (`id`) order with no filters, so a client paging across the deploy keeps its place.
 */
const decodeLegacyIdCursor = (raw: string): { value: string; id: string } | null => {
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const isCanonical = decoded.length > 0 && Buffer.from(decoded, "utf8").toString("base64url") === raw;
  return isCanonical && /^[a-z0-9]+$/.test(decoded) ? { value: decoded, id: decoded } : null;
};

const decodeCursor = (
  raw: string,
  sortBy: TV3ContactAttributeKeysListQuery["sortBy"],
  fp: string
): { value: string | null; id: string } => {
  try {
    return decodeSortCursor(raw, { kind: CONTACT_ATTRIBUTE_KEYS_CURSOR_KIND, sortBy, fp });
  } catch (error) {
    const legacy = sortBy === "id" ? decodeLegacyIdCursor(raw) : null;
    if (legacy) return legacy;
    throw error instanceof InvalidInputError ? error : new InvalidInputError("The cursor is invalid.");
  }
};

/**
 * Filter, sort and page. Throws `InvalidInputError` for a cursor that is malformed or was issued for a
 * different sort or filter set; the operation maps it to a 400 naming `cursor`.
 */
export function listContactAttributeKeysPage<T extends TV3ContactAttributeKeyRow>(
  keys: readonly T[],
  contactDirectoryId: string,
  query: TV3ContactAttributeKeysListQuery
): { page: T[]; nextCursor: string | null; totalCount: number } {
  const sort = SORTS[query.sortBy];
  const fp = computeContactAttributeKeysFingerprint(contactDirectoryId, query);
  return pageBySortCursor(
    keys.filter((key) => matchesContactAttributeKeyFilters(key, query)),
    {
      limit: query.limit,
      cursor: query.cursor,
      kind: CONTACT_ATTRIBUTE_KEYS_CURSOR_KIND,
      sortBy: query.sortBy,
      fp,
      sortValue: sort.value,
      direction: sort.direction,
      decodeCursor: (raw) => decodeCursor(raw, query.sortBy, fp),
    }
  );
}
