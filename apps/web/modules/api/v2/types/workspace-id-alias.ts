import { z } from "zod";
import type { ZodOpenApiOverrideMeta } from "zod-openapi";
import { ZId } from "@formbricks/types/common";

/**
 * Longest workspace or legacy environment ID a v2 body may name. Both are cuids (24 or 25 characters); the
 * cap is generous, and only bounds what `ZId` alone does not.
 */
export const MAX_WORKSPACE_ID_LENGTH = 64;

/** A workspace or legacy environment ID in a v2 body: what `resolveBodyIdsV2` looks up (ENG-8286). */
export const ZBodyWorkspaceId = ZId.max(MAX_WORKSPACE_ID_LENGTH);

/** What `ZBodyWorkspaceId` accepts, in words, for error messages and the OpenAPI description. */
export const BODY_WORKSPACE_ID_RULE = `lowercase letters and digits, at most ${MAX_WORKSPACE_ID_LENGTH} characters`;

// The documented shape of a lone alias, generated from `ZBodyWorkspaceId` so the two cannot drift.
const { pattern: BODY_WORKSPACE_ID_PATTERN } = z.toJSONSchema(ZBodyWorkspaceId) as { pattern: string };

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
  workspaceId: ZBodyWorkspaceId.optional().describe(
    "The ID of the workspace. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
  ),
  environmentId: z
    .string()
    .min(1)
    .nullish()
    .catch(undefined)
    .meta({
      deprecated: true,
      description: `Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present. Any value is accepted beside a workspaceId and ignored; sent alone, it must be a workspace or legacy environment ID: ${BODY_WORKSPACE_ID_RULE}.`,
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

/**
 * OpenAPI form of `refineWorkspaceIdOrAlias`, with the ID shape `resolveBodyIdsV2` checks: the alias counts
 * only as an ID.
 */
export const workspaceIdOrAliasOpenApiMeta = {
  override: {
    anyOf: [
      { required: ["workspaceId"] },
      {
        required: ["environmentId"],
        properties: {
          environmentId: {
            type: "string" as const,
            minLength: 1,
            maxLength: MAX_WORKSPACE_ID_LENGTH,
            pattern: BODY_WORKSPACE_ID_PATTERN,
          },
        },
      },
    ],
  },
};
