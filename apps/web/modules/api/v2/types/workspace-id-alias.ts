import type { z } from "zod";

type TWorkspaceIdOrAlias = { workspaceId?: string; environmentId?: string };

/**
 * v2 request bodies accept `environmentId` as a deprecated alias for `workspaceId`, so each field is
 * optional on its own but one of them is required. Pair this refinement with
 * `workspaceIdOrAliasOpenApiMeta` so the published spec states the same rule.
 */
export const refineWorkspaceIdOrAlias = (data: TWorkspaceIdOrAlias, ctx: z.RefinementCtx) => {
  if (!data.workspaceId && !data.environmentId) {
    ctx.addIssue({
      code: "custom",
      message: "Either workspaceId or environmentId must be provided",
      path: ["workspaceId"],
    });
  }
};

/** OpenAPI form of `refineWorkspaceIdOrAlias`: at least one of the two, and both are allowed. */
export const workspaceIdOrAliasOpenApiMeta = {
  override: { anyOf: [{ required: ["workspaceId"] }, { required: ["environmentId"] }] },
};
