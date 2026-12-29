import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { ZId } from "@formbricks/types/common";
import { Result, err, ok } from "@formbricks/types/error-handlers";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { findWorkspaceByIdOrLegacyEnvId } from "@/lib/utils/resolve-client-id";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Longest workspace or legacy environment ID the resolver looks up. Both are cuids (24 or 25 characters);
 * the cap is generous, and only bounds what `ZId` alone does not.
 */
export const MAX_WORKSPACE_ID_LENGTH = 64;

const ZRequestedWorkspaceId = ZId.max(MAX_WORKSPACE_ID_LENGTH);

type TIdField = "workspaceId" | "environmentId";

/** Names the shape and the length cap, as a cap's error must (CODING_STANDARDS.md, "Input Limits"). */
export const invalidIdIssue = (field: TIdField): string =>
  `${field} must be an ID: lowercase letters and digits, at most ${MAX_WORKSPACE_ID_LENGTH} characters`;

/**
 * The same answer for a workspace that does not exist and one in another organization (ENG-8286), so the
 * reply never tells a key whether another tenant's ID exists.
 */
const workspaceNotFound = (): ApiErrorResponseV2 => ({
  type: "not_found",
  details: [{ field: "workspaceId", issue: "workspace not found" }],
});

/**
 * The ID the body names and the field it came from, or null when it names none.
 *
 * `bodyTransform` runs on the raw JSON body, before the route's schema, so nothing has checked these
 * values yet: an object would reach Prisma as a filter (ENG-8286). `workspaceId` wins when present, and
 * then must be an ID. The deprecated `environmentId` alias counts only as a string, as its schema
 * (`workspaceIdOrAliasFields`) reads any other value as absent.
 */
const pickRequestedId = (body: Record<string, unknown>): { field: TIdField; value: unknown } | null => {
  if (body.workspaceId !== undefined && body.workspaceId !== null) {
    return { field: "workspaceId", value: body.workspaceId };
  }
  if (typeof body.environmentId === "string" && body.environmentId !== "") {
    return { field: "environmentId", value: body.environmentId };
  }
  return null;
};

/**
 * Resolves workspaceId for v2 management routes, checking permissions accordingly.
 *
 * - Accepts `workspaceId` or `environmentId` (legacy alias); either must be an ID, checked before any lookup.
 * - Resolves legacy environment IDs to canonical workspace IDs.
 * - Answers `not_found` alike for a missing workspace and one in another organization.
 * - If not provided: returns an error.
 *
 * On success, returns the resolved `workspaceId`.
 */
export const resolveBodyIdsV2 = async (
  body: Record<string, unknown>,
  authentication: TAuthenticationApiKey,
  method: HttpMethod
): Promise<Result<{ workspaceId: string }, ApiErrorResponseV2>> => {
  const requested = pickRequestedId(body);

  if (!requested) {
    return err({
      type: "bad_request",
      details: [{ field: "workspaceId", issue: "workspaceId must be provided" }],
    });
  }

  const parsedId = ZRequestedWorkspaceId.safeParse(requested.value);
  if (!parsedId.success) {
    return err({
      type: "bad_request",
      details: [{ field: requested.field, issue: invalidIdIssue(requested.field) }],
    });
  }

  const workspace = await findWorkspaceByIdOrLegacyEnvId(parsedId.data);

  // ENG-1749 defense-in-depth: even if the API key somehow carries a permission row for this workspace,
  // refuse it unless the workspace belongs to the key's own organization. This is a second, independent
  // tenant boundary behind the create-time check in createApiKey. It answers as for a missing workspace
  // (ENG-8286).
  if (!workspace || workspace.organizationId !== authentication.organizationId) {
    return err(workspaceNotFound());
  }

  if (
    !(await can(
      { type: "apiKey", id: authentication.apiKeyId },
      getWorkspaceAuthorizationActionForMethod(method),
      { type: "workspace", id: workspace.id }
    ))
  ) {
    return err({ type: "forbidden" });
  }

  return ok({ workspaceId: workspace.id });
};
