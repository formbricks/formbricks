import "server-only";
import { prisma } from "@formbricks/database";
import type { ContactDirectoryMatchingKey } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getV3AuthorizationActor } from "./auth";
import { assertV3ContactsEnabled } from "./contacts-entitlement";
import { applyRateLimitOrRespond } from "./operation-rate-limit";
import { problemForbidden, problemUnauthorized } from "./response";
import type { TV3Authentication } from "./types";

/**
 * The one gate for a contact directory's contents (contacts, attribute keys and values, segments) under
 * `/api/v3/contact-directories/{contactDirectoryId}/…` (ADR 0096). Every content operation calls it,
 * REST and MCP alike.
 *
 * Contents follow workspace permissions, as in the app: `read` (or `write`) on **any** workspace linked
 * to the directory reaches them. The organization-level Contact directories permission reaches none of
 * them, and a directory with no linked workspace has no reachable contents. One SpiceDB lookup answers
 * which workspaces the caller holds (two under an MCP grant, whose reach is applied) alongside the one
 * query that reads the directory and its workspaces, so the check costs the same whatever the number of
 * linked workspaces. Under a grant that selects workspaces, a linked workspace the grant reaches confirms
 * the reach, so a later refusal (the licence) reaches the agent as it is; a refusal reads as not found.
 *
 * An unknown directory, a directory of another organization and a refused caller all answer the same
 * 403, so directory ids cannot be probed. The Contacts licence is checked after authorization, so an
 * unauthorized caller never learns the organization's plan.
 */

export type TV3ContactDirectoryContentsAccessLevel = "read" | "write";

export type TV3ContactDirectoryContents = {
  contactDirectoryId: string;
  organizationId: string;
  matchingKey: ContactDirectoryMatchingKey;
  /**
   * The workspaces linked to the directory that the caller holds the level on, in id order, never
   * empty. What a caller reads is scoped by the directory; this says which workspaces' own records
   * (a segment's surveys) it may see, and gives a workspace-scoped helper an authorized one.
   */
  workspaceIds: [string, ...string[]];
};

const readDirectory = async (contactDirectoryId: string) =>
  await prisma.contactDirectory.findUnique({
    where: { id: contactDirectoryId },
    select: {
      id: true,
      organizationId: true,
      matchingKey: true,
      workspaces: { select: { id: true }, orderBy: { id: "asc" } },
    },
  });

export async function requireV3ContactDirectoryContents(
  authentication: TV3Authentication,
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  requestId: string,
  instance: string
): Promise<Response | TV3ContactDirectoryContents> {
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return problemUnauthorized(requestId, "Not authenticated", instance);

  // One query, awaited twice: by the lookup (the candidates) and here (the directory).
  const directoryQuery = readDirectory(contactDirectoryId);
  const [directory, workspaceIds] = await Promise.all([
    directoryQuery,
    lookupAuthorizedWorkspaceIdsAmong(
      actor,
      level,
      directoryQuery.then((found) => (found?.workspaces ?? []).map(({ id }) => id))
    ),
  ]);
  const [first, ...rest] = workspaceIds;
  if (!directory || first === undefined) {
    logger
      .withContext({ requestId, contactDirectoryId })
      .warn({ statusCode: 403, found: Boolean(directory) }, "Contact directory contents refused");
    return problemForbidden(requestId, undefined, instance);
  }

  // A key belongs to one organization and never reaches another directory, whatever workspace
  // relationships SpiceDB still holds for it: the metadata gate (`requireV3ContactDirectoriesAccess`)
  // makes the same check, and the contents gate must not be the weaker way in.
  if (
    authentication &&
    "apiKeyId" in authentication &&
    authentication.organizationId !== directory.organizationId
  ) {
    logger
      .withContext({ requestId, contactDirectoryId })
      .warn({ statusCode: 403 }, "Contact directory of another organization");
    return problemForbidden(requestId, undefined, instance);
  }

  const notEntitled = await assertV3ContactsEnabled(directory.organizationId, requestId, instance);
  if (notEntitled) return notEntitled;

  return {
    contactDirectoryId: directory.id,
    organizationId: directory.organizationId,
    matchingKey: directory.matchingKey,
    workspaceIds: [first, ...rest],
  };
}

/**
 * The gate, and for a write the per-workspace budget the app charges contact, attribute key and segment
 * writes (`actions.stateMutation`), on the linked workspace the write goes through, so the API can't get
 * round the app's limit. Charged once the caller is known to be allowed.
 */
export async function requireV3ContactDirectoryContentsWrite(
  authentication: TV3Authentication,
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  requestId: string,
  instance: string
): Promise<Response | TV3ContactDirectoryContents> {
  const access = await requireV3ContactDirectoryContents(
    authentication,
    contactDirectoryId,
    level,
    requestId,
    instance
  );
  if (access instanceof Response || level === "read") return access;

  const limited = await applyRateLimitOrRespond(
    rateLimitConfigs.actions.stateMutation,
    access.workspaceIds[0],
    { requestId, instance }
  );
  return limited ?? access;
}
