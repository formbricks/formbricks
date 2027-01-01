import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";

export type TResolvedClientIds = {
  workspaceId: string;
};

/**
 * Finds a workspace by its primary id or by legacyEnvironmentId in a single query.
 * Both columns have unique indexes so the query planner will use index scans.
 * Returns the workspace and its parent IDs if found, null otherwise.
 *
 * Anything but a non-empty string finds nothing, without a query: Prisma reads an object in `where` as a
 * filter (`{ startsWith }`, `{ not }`), so an unchecked value from a request body would match workspaces it
 * does not name (ENG-8286). The v1 and v2 body resolvers validate first; other callers pass path or stored IDs
 * and rely on this guard.
 */
const findClientWorkspace = async (id: string) => {
  if (typeof id !== "string" || id === "") return null;
  return await prisma.workspace.findFirst({
    where: { OR: [{ id }, { legacyEnvironmentId: id }] },
    select: { id: true, organizationId: true, contactDirectoryId: true },
  });
};

export type TResolvedClientWorkspace = NonNullable<Awaited<ReturnType<typeof findClientWorkspace>>>;

export const findWorkspaceByIdOrLegacyEnvId = async (id: string) => {
  const workspace = await findClientWorkspace(id);
  return workspace ? { id: workspace.id, organizationId: workspace.organizationId } : null;
};

/**
 * Most client ids one process remembers (ENG-3703). An entry is an id and a workspace id, so the bound
 * holds the map near 1 MB; past it the oldest entry goes. Only ids that resolved to a workspace enter it.
 */
const MAX_REMEMBERED_CLIENT_IDS = 10_000;

/** The workspace each client id resolved to in this process, oldest first (ENG-3703). */
const resolvedClientIds = new Map<string, string>();

const rememberResolvedClientId = (id: string, workspaceId: string): void => {
  resolvedClientIds.delete(id);
  if (resolvedClientIds.size >= MAX_REMEMBERED_CLIENT_IDS) {
    const oldest = resolvedClientIds.keys().next().value;
    if (oldest !== undefined) resolvedClientIds.delete(oldest);
  }
  resolvedClientIds.set(id, workspaceId);
};

/**
 * The workspace a client id (a workspace id or a legacy environment id) last resolved to in this process,
 * without a database read (ENG-3703). A hint, not a check: a workspace deleted since still shows here, so
 * a caller only uses it to find a cached payload that deleting the workspace clears, and resolves the id
 * through `resolveClientApiIds` whenever that payload is missing.
 */
export const getRememberedClientWorkspaceId = (id: string): string | undefined => resolvedClientIds.get(id);

/**
 * Resolves a URL parameter that may be a workspaceId or a legacy environmentId.
 *
 * - Looks up the id in the Workspace table by primary key first.
 * - Falls back to a lookup by legacyEnvironmentId for backward compatibility.
 * - Returns null if both lookups fail.
 */
export const resolveClientWorkspace = reactCache(async (id: string) => {
  const workspace = await findClientWorkspace(id);

  if (workspace) {
    rememberResolvedClientId(id, workspace.id);
    return workspace;
  }

  resolvedClientIds.delete(id);
  return null;
});

export const resolveClientApiIds = reactCache(async (id: string): Promise<TResolvedClientIds | null> => {
  const workspace = await resolveClientWorkspace(id);
  return workspace ? { workspaceId: workspace.id } : null;
});
