import { z } from "zod";
import { V3_LIST_DEFAULT_LIMIT, V3_LIST_MAX_LIMIT } from "@/app/api/v3/lib/cursor-pagination";

/**
 * `GET /api/v3/workspaces`: the standard v3 page, `limit` (coerced from its query-string form) and an
 * opaque `cursor`. Strict, so an unknown parameter answers 400 instead of being ignored.
 */
export const ZV3WorkspacesListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(V3_LIST_MAX_LIMIT).default(V3_LIST_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
});
export type TV3WorkspacesListQuery = z.infer<typeof ZV3WorkspacesListQuery>;
