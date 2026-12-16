import { z } from "zod";

type TWorkspaceIdOrAlias = { workspaceId?: string; environmentId?: string };

/** OpenAPI meta for an object that needs at least one of `fields`; any number of them may be present. */
export const requireAnyOfOpenApiMeta = (fields: readonly string[]) => ({
  override: { anyOf: fields.map((field) => ({ required: [field] })) },
});

/**
 * The `workspaceId` field of a v2 request body and its deprecated `environmentId` alias. Each is optional
 * on its own; pair them with `refineWorkspaceIdOrAlias` and `workspaceIdOrAliasOpenApiMeta`.
 *
 * The alias is a plain string: bodies stripped it before it was documented, so an unused alias beside a
 * valid `workspaceId` must not start failing validation. `resolveBodyIdsV2` looks up whichever ID wins.
 */
export const workspaceIdOrAliasFields = {
  workspaceId: z
    .cuid2()
    .optional()
    .describe(
      "The ID of the workspace. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
    ),
  environmentId: z.string().optional().meta({
    deprecated: true,
    description:
      "Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present.",
  }),
};

/** Rejects a body that names neither `workspaceId` nor its `environmentId` alias. */
export const refineWorkspaceIdOrAlias = (data: TWorkspaceIdOrAlias, ctx: z.RefinementCtx) => {
  if (!data.workspaceId && !data.environmentId) {
    ctx.addIssue({
      code: "custom",
      message: "Either workspaceId or environmentId must be provided",
      path: ["workspaceId"],
    });
  }
};

/** OpenAPI form of `refineWorkspaceIdOrAlias`. */
export const workspaceIdOrAliasOpenApiMeta = requireAnyOfOpenApiMeta(["workspaceId", "environmentId"]);
