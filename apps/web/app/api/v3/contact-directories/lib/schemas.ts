import { z } from "zod";
import { zGetContactDirectoryV3Path, zListContactDirectoriesV3Query } from "@formbricks/api-v3-schemas";
import { V3_LIST_DEFAULT_LIMIT, V3_LIST_MAX_LIMIT } from "@/app/api/v3/lib/cursor-pagination";

/**
 * The request schemas of the v3 contact directory routes. The shapes are generated from the contract
 * (`@formbricks/api-v3-schemas`); this module adds only what a generated schema cannot carry: strictness
 * (an unknown key answers 400), and a `limit` coerced from its query-string form.
 */

export const ZV3ContactDirectoryListQuery = z.strictObject({
  ...zListContactDirectoriesV3Query.shape,
  limit: z.coerce.number().int().min(1).max(V3_LIST_MAX_LIMIT).default(V3_LIST_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
});
export type TV3ContactDirectoryListQuery = z.infer<typeof ZV3ContactDirectoryListQuery>;

export const ZV3ContactDirectoryIdParams = z.strictObject(zGetContactDirectoryV3Path.shape);
export type TV3ContactDirectoryIdParams = z.infer<typeof ZV3ContactDirectoryIdParams>;
