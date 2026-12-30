import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { responses } from "@/app/lib/api/response";
import { can } from "@/lib/authorization";
import { getWorkspaceAuthorizationActionForMethod } from "@/lib/authorization/permission-action";
import { isJsonObject } from "@/lib/utils/object";
import { findWorkspaceByIdOrLegacyEnvId } from "@/lib/utils/resolve-client-id";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The answer to a JSON body of `null`, an array or a primitive: it holds no fields to read. */
export const nonObjectBodyResponse = (): Response =>
  responses.badRequestResponse("Request body must be a JSON object");

/**
 * Given a request body that must contain workspaceId (or legacy environmentId),
 * validates workspace-level permission and returns the authorized body.
 *
 * Returns `{ body, alreadyAuthorized: true }` when workspace-level auth was used.
 * Returns an error response if authorization fails.
 */
export const resolveBodyIds = async <T extends Record<string, unknown>>(
  body: T,
  authentication: TAuthenticationApiKey,
  method: HttpMethod
): Promise<
  | { ok: true; body: T & { workspaceId: string }; alreadyAuthorized: boolean }
  | { ok: false; response: Response }
> => {
  // A JSON body of `null`, an array or a primitive holds no ID; reading a field off it would throw.
  if (!isJsonObject(body)) {
    return { ok: false, response: nonObjectBodyResponse() };
  }

  // Accept workspaceId or environmentId (legacy alias)
  const rawId = (body.workspaceId ?? body.environmentId) as string | undefined;

  if (!rawId) {
    return {
      ok: false,
      response: responses.badRequestResponse("workspaceId must be provided"),
    };
  }

  if (typeof rawId !== "string") {
    return { ok: false, response: responses.badRequestResponse("workspaceId must be a string") };
  }

  // Resolve to canonical workspace id (handles legacy environment IDs)
  // A workspace in another organization answers as a missing one (ENG-8286), so the reply never tells a key
  // whether another tenant's ID exists. Also a tenant boundary of its own behind `can()` (ENG-1749).
  const workspace = await findWorkspaceByIdOrLegacyEnvId(rawId);
  if (workspace?.organizationId !== authentication.organizationId) {
    return { ok: false, response: responses.notFoundResponse("Workspace", rawId) };
  }

  const workspaceId = workspace.id;

  if (
    !(await can(
      { type: "apiKey", id: authentication.apiKeyId },
      getWorkspaceAuthorizationActionForMethod(method),
      { type: "workspace", id: workspaceId }
    ))
  ) {
    return { ok: false, response: responses.unauthorizedResponse() };
  }

  return {
    ok: true,
    body: { ...body, workspaceId },
    alreadyAuthorized: true,
  };
};
