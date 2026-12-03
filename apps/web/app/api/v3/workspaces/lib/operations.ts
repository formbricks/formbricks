import "server-only";
import { logger } from "@formbricks/logger";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { InvalidInputError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { computeFilterFingerprint } from "@/app/api/v3/lib/keyset-cursor";
import {
  problemBadRequest,
  problemInternalError,
  problemUnauthorized,
  successListResponse,
} from "@/app/api/v3/lib/response";
import { pageBySortCursor } from "@/app/api/v3/lib/sort-cursor";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import type { TAuthorizationActor } from "@/lib/authorization";
import { lookupAuthorizedWorkspaceIds } from "@/lib/authorization/resource-list";
import { AuthzedError } from "@/lib/authzed/errors";
import {
  type TWorkspaceSummary,
  getOrganizationScopedWorkspacesByIdsForUser,
  getWorkspacesByIds,
} from "@/lib/workspace/service";
import { listDashboardViewerWorkspacesForUser } from "@/modules/ee/analysis/lib/dashboard-viewer-access";
import type { TV3WorkspacesListQuery } from "./schemas";

export const WORKSPACES_CURSOR_KIND = "workspaces";
const WORKSPACES_SORT = "name";

type TListV3WorkspacesParams = {
  authentication: TV3Authentication;
  query: TV3WorkspacesListQuery;
  requestId: string;
  instance: string;
};

/**
 * Minimal DTO — never return the raw Workspace entity (no config/env/styling internals). `contactDirectoryId`
 * is the contact directory the workspace uses, or null: how a caller with only workspace permissions finds
 * its contacts (ADR 0065).
 */
type TV3WorkspaceListItem = {
  id: string;
  name: string;
  organizationId: string;
  contactDirectoryId: string | null;
};

type TResolvedWorkspaceList = Readonly<{
  items: ReadonlyArray<TV3WorkspaceListItem>;
}>;

const serializeV3WorkspaceListItem = (workspace: TWorkspaceSummary): TV3WorkspaceListItem => ({
  id: workspace.id,
  name: workspace.name,
  organizationId: workspace.organizationId,
  contactDirectoryId: workspace.contactDirectoryId,
});

/** Session user's accessible workspaces from one authoritative `LookupResources(workspace, read)`. */
async function fetchSessionWorkspaces(
  userId: string,
  actor: Extract<TAuthorizationActor, { type: "user" }>
): Promise<TResolvedWorkspaceList> {
  const [workspaceIds, viewerWorkspaces] = await Promise.all([
    lookupAuthorizedWorkspaceIds(actor),
    // A Dashboard viewer holds no workspace `read` (ADR-0025); the workspaces whose dashboards it may
    // read come from `workspace#dashboard_read`, so its client can find the ids the dashboard tools take.
    listDashboardViewerWorkspacesForUser(userId),
  ]);
  const workspaces = await getOrganizationScopedWorkspacesByIdsForUser(userId, [...workspaceIds]);
  return {
    items: [...workspaces, ...viewerWorkspaces].map(serializeV3WorkspaceListItem),
  };
}

/** API key's accessible workspaces: the authoritative SpiceDB `workspace.read` result in its organization. */
async function fetchApiKeyWorkspaces(
  keyAuth: TAuthenticationApiKey,
  actor: Extract<TAuthorizationActor, { type: "apiKey" }>
): Promise<TResolvedWorkspaceList> {
  const workspaceIds = await lookupAuthorizedWorkspaceIds(actor);
  const workspaces = await getWorkspacesByIds(keyAuth.organizationId, [...workspaceIds]);
  const sameOrganizationWorkspaces = workspaces.filter(
    (workspace) => workspace.organizationId === keyAuth.organizationId
  );
  return {
    items: sameOrganizationWorkspaces.map(serializeV3WorkspaceListItem),
  };
}

/** The principal's accessible workspaces, or null when the authentication names no usable principal. */
async function fetchPrincipalWorkspaces(
  authentication: NonNullable<TV3Authentication>,
  actor: TAuthorizationActor
): Promise<TResolvedWorkspaceList | null> {
  if ("user" in authentication && authentication.user?.id) {
    return actor.type === "user" ? fetchSessionWorkspaces(authentication.user.id, actor) : null;
  }
  if (
    "apiKeyId" in authentication &&
    authentication.apiKeyId &&
    Array.isArray(authentication.workspacePermissions)
  ) {
    return actor.type === "apiKey" ? fetchApiKeyWorkspaces(authentication, actor) : null;
  }
  return null;
}

/**
 * List the workspaces the authenticated principal can access (session user or API key). There is no
 * `workspaceId` input, so there is no IDOR surface — the result is always derived from the caller's own
 * live membership / key grants, never from client-supplied ids.
 *
 * Thin orchestrator: resolve the principal's workspaces → dedupe → order → page → respond. The per-
 * principal access resolution lives in the `fetch*Workspaces` helpers.
 *
 * Paged in memory: SpiceDB answers the whole authorized set in one lookup whatever the page, and a
 * caller's workspaces are bounded by its memberships or key grants, so the page is cut after one read.
 * Ordered by case-folded name, then id, by code unit, so every replica pages identically. The cursor is
 * bound to the caller: another caller's cursor is a 400, never a peek at where someone else's list was.
 */
export async function listV3Workspaces({
  authentication,
  query,
  requestId,
  instance,
}: TListV3WorkspacesParams): Promise<Response> {
  if (!authentication) {
    return problemUnauthorized(requestId, "Not authenticated", instance);
  }

  const log = logger.withContext({ requestId });

  try {
    const actor = getV3AuthorizationActor(authentication);
    const resolved = actor ? await fetchPrincipalWorkspaces(authentication, actor) : null;
    if (!actor || !resolved) {
      return problemUnauthorized(requestId, "Not authenticated", instance);
    }

    // Dedupe by id (defensive): a session's viewer workspaces can repeat a readable one.
    const deduped = Array.from(new Map(resolved.items.map((item) => [item.id, item])).values());
    const { page, nextCursor } = pageBySortCursor(deduped, {
      limit: query.limit,
      cursor: query.cursor,
      kind: WORKSPACES_CURSOR_KIND,
      sortBy: WORKSPACES_SORT,
      fp: computeFilterFingerprint({ actorType: actor.type, actorId: actor.id }),
      sortValue: (workspace) => workspace.name.toLowerCase(),
    });

    return successListResponse(
      page,
      { limit: query.limit, nextCursor },
      { requestId, cache: "private, no-store" }
    );
  } catch (error) {
    if (error instanceof InvalidInputError) {
      log.warn({ statusCode: 400 }, "Invalid pagination cursor");
      return problemBadRequest(requestId, "Invalid query parameters", {
        instance,
        invalid_params: [{ name: "cursor", reason: error.message }],
      });
    }
    // Keep this boundary observable without serializing raw SDK/database errors or tenant identifiers.
    log.error(
      {
        errorCode: error instanceof AuthzedError ? error.code : "internal",
        statusCode: 500,
      },
      "Failed to list workspaces"
    );
    return problemInternalError(requestId, "An unexpected error occurred.", instance);
  }
}
