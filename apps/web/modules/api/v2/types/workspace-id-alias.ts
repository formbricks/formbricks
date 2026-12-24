import { z } from "zod";
import type { ZodOpenApiOverrideMeta } from "zod-openapi";

type TWorkspaceIdOrAlias = { workspaceId?: string; environmentId?: string | null };

/** OpenAPI meta for an object that needs at least one of `fields`; any number of them may be present. */
export const requireAnyOfOpenApiMeta = (fields: readonly string[]) => ({
  override: { anyOf: fields.map((field) => ({ required: [field] })) },
});

// Documents the alias as any value, as the server treats it; `workspaceIdOrAliasOpenApiMeta` constrains it
// in the one branch that relies on it. Typed explicitly: not every tsconfig loads zod-openapi's meta types.
const documentAsAnyValue: ZodOpenApiOverrideMeta = ({ jsonSchema }) => {
  delete jsonSchema.anyOf;
  delete jsonSchema.type;
  delete jsonSchema.minLength;
};

/**
 * The `workspaceId` field of a v2 request body and its deprecated `environmentId` alias. Each is optional
 * on its own; pair them with `refineWorkspaceIdOrAlias` and `workspaceIdOrAliasOpenApiMeta`.
 *
 * Bodies stripped the alias before it was documented, so no value of it may start failing validation: a
 * non-string reads as absent. `resolveBodyIdsV2` has already looked up whichever ID wins.
 */
export const workspaceIdOrAliasFields = {
  workspaceId: z
    .cuid2()
    .optional()
    .describe(
      "The ID of the workspace. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
    ),
  environmentId: z.string().min(1).nullish().catch(undefined).meta({
    deprecated: true,
    description:
      "Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present. Any value is accepted beside a workspaceId and ignored; sent alone, it must be a non-empty string.",
    override: documentAsAnyValue,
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

/** OpenAPI form of `refineWorkspaceIdOrAlias`: the alias counts only as a non-empty string. */
export const workspaceIdOrAliasOpenApiMeta = {
  override: {
    anyOf: [
      { required: ["workspaceId"] },
      {
        required: ["environmentId"],
        properties: { environmentId: { type: "string" as const, minLength: 1 } },
      },
    ],
  },
};
