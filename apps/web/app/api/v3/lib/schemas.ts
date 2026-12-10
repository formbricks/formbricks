import { z } from "zod";
import { V3_LIST_DEFAULT_LIMIT, V3_LIST_MAX_LIMIT } from "@/app/api/v3/lib/cursor-pagination";

/**
 * Shared query schema for workspace-scoped v3 reference-list endpoints (action classes, contact
 * attribute keys): a required `workspaceId` plus the standard cursor-pagination `limit` + `cursor`.
 */
export const ZV3WorkspaceListQuery = z
  .object({
    workspaceId: z.cuid2(),
    limit: z.coerce.number().int().min(1).max(V3_LIST_MAX_LIMIT).default(V3_LIST_DEFAULT_LIMIT),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type TV3WorkspaceListQuery = z.infer<typeof ZV3WorkspaceListQuery>;

/**
 * For operations that accept no query parameters at all. `.strict()` is the point: without it an
 * unrecognized parameter is silently ignored, and a silently-ignored filter returns more data than the
 * caller believes they asked for.
 *
 * Lived in `surveys/schemas.ts` until the response operations needed it too; it was never
 * survey-specific.
 */
export const ZV3EmptyQuery = z.object({}).strict();

/**
 * PostgreSQL stores neither a `text` nor a `jsonb` string holding U+0000, so a body carrying one would
 * fail its write with a 500. `JSON.stringify` writes that character as the escape below, and nothing
 * else in a body can produce the escape, so one scan of the serialized body finds it at any depth. Use it
 * as a `superRefine` on a write body.
 */
export const refineNoNullBytes = (body: unknown, ctx: z.RefinementCtx): void => {
  if (JSON.stringify(body).includes(String.raw`\u0000`)) {
    ctx.addIssue({ code: "custom", message: "Text must not contain NULL bytes", path: [] });
  }
};
