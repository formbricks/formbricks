import { z } from "zod";
import { ZId } from "@formbricks/types/common";

/** Longest tag name a create or a rename may set. */
export const TAG_NAME_MAX_LENGTH = 255;

/**
 * `POST /api/internal/tags` body: a new tag in a workspace. The name is kept as typed, as the server action
 * kept it, but bounded, and refuses the NUL character Postgres can't store.
 */
export const ZCreateTagBody = z
  .object({
    workspaceId: ZId,
    name: z
      .string()
      .max(TAG_NAME_MAX_LENGTH)
      .refine((name) => !name.includes("\u0000"), { error: "Tag name must not contain NUL characters" }),
  })
  .strict();

export type TCreateTagBody = z.infer<typeof ZCreateTagBody>;

export const ZTagIdParams = z.object({ tagId: z.cuid2() }).strict();

/** `GET /api/internal/tags` query: the workspace whose tags the settings page lists. */
export const ZTagListQuery = z.object({ workspaceId: z.cuid2() }).strict();

/**
 * `PATCH /api/internal/tags/{tagId}` body. The old `updateTagNameAction` accepted a bare `z.string()` and the
 * component trimmed before calling. Trimming and rejecting empty here instead means a blank rename is a 422
 * rather than a tag silently named "".
 */
export const ZRenameTagBody = z.object({ name: z.string().trim().min(1).max(TAG_NAME_MAX_LENGTH) }).strict();

/** `POST /api/internal/tags/{tagId}/merge` body: the tag that takes over `{tagId}`'s responses. */
export const ZMergeTagBody = z.object({ newTagId: z.cuid2() }).strict();

export type TTagIdParams = z.infer<typeof ZTagIdParams>;
export type TTagListQuery = z.infer<typeof ZTagListQuery>;
