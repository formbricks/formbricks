import { z } from "zod";
import {
  zCreateContactDirectoryRequest,
  zGetContactDirectoryV3Path,
  zLinkContactDirectoryWorkspaceV3Path,
  zListContactDirectoriesV3Query,
  zPatchContactDirectoryRequest,
  zUnlinkContactDirectoryWorkspaceV3Query,
} from "@formbricks/api-v3-schemas";
import { hasNoNullByte } from "@formbricks/types/embedded-data";
import { V3_LIST_DEFAULT_LIMIT, V3_LIST_MAX_LIMIT } from "@/app/api/v3/lib/cursor-pagination";

/**
 * The request schemas of the v3 contact directory routes. The shapes are generated from the contract
 * (`@formbricks/api-v3-schemas`); this module adds only what a generated schema cannot carry, each
 * answering 400: strictness for the query and path (an unknown key), a `limit` coerced from its
 * query-string form, and a name that is blank once trimmed or holds U+0000, which the contract states in
 * prose. The name's 100-character cap is the contract's and the app's (`CONTACT_DIRECTORY_NAME_MAX_LENGTH`,
 * held equal by `schemas.test.ts`); the workspace cap is `CONTACT_DIRECTORY_WORKSPACES_MAX` likewise.
 *
 * What needs the organization (a name another directory holds, a workspace in another directory) is the
 * directory service's to refuse, with a 409.
 */

export const ZV3ContactDirectoryListQuery = z.strictObject({
  ...zListContactDirectoriesV3Query.shape,
  limit: z.coerce.number().int().min(1).max(V3_LIST_MAX_LIMIT).default(V3_LIST_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
});
export type TV3ContactDirectoryListQuery = z.infer<typeof ZV3ContactDirectoryListQuery>;

export const ZV3ContactDirectoryIdParams = z.strictObject(zGetContactDirectoryV3Path.shape);
export type TV3ContactDirectoryIdParams = z.infer<typeof ZV3ContactDirectoryIdParams>;

const refineName = (name: string | undefined, ctx: z.RefinementCtx): void => {
  if (name === undefined) return;
  if (name.trim() === "") {
    ctx.addIssue({ code: "custom", message: "A contact directory needs a name", path: ["name"] });
  }
  if (!hasNoNullByte(name)) {
    ctx.addIssue({ code: "custom", message: "Must not contain NUL characters", path: ["name"] });
  }
};

export const ZV3CreateContactDirectoryBody = zCreateContactDirectoryRequest.superRefine((body, ctx) =>
  refineName(body.name, ctx)
);
export type TV3CreateContactDirectoryBody = z.infer<typeof ZV3CreateContactDirectoryBody>;

export const ZV3PatchContactDirectoryBody = zPatchContactDirectoryRequest.superRefine((body, ctx) =>
  refineName(body.name, ctx)
);
export type TV3PatchContactDirectoryBody = z.infer<typeof ZV3PatchContactDirectoryBody>;

/** `…/{contactDirectoryId}/workspaces/{workspaceId}`: both ids, and nothing else. */
export const ZV3ContactDirectoryWorkspaceParams = z.strictObject(zLinkContactDirectoryWorkspaceV3Path.shape);
export type TV3ContactDirectoryWorkspaceParams = z.infer<typeof ZV3ContactDirectoryWorkspaceParams>;

/** The unlink's query: `targetedSurveys` (pause | keep) at most. */
export const ZV3UnlinkContactDirectoryWorkspaceQuery = z.strictObject(
  zUnlinkContactDirectoryWorkspaceV3Query.shape
);
export type TV3UnlinkContactDirectoryWorkspaceQuery = z.infer<typeof ZV3UnlinkContactDirectoryWorkspaceQuery>;
