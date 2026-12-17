import "server-only";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { type TAuthorizationActor, can } from "@/lib/authorization";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import type { TDirectoryContentsWriteAccess } from "@/modules/ee/contacts/directories/lib/directory-link-access";

/**
 * Organization manage (`organization.manage`: Owners and Managers), for a user. Under an MCP grant `can`
 * also asks the grant's reach on the organization, which only a grant selecting the whole organization
 * has (ADR 0042). An API key never holds it: it covers the organization by writing every workspace, which
 * the save checks against the workspaces its lock shows.
 */
const resolveWholeOrganization = async (
  actor: TAuthorizationActor,
  organizationId: string
): Promise<TDirectoryContentsWriteAccess["wholeOrganization"]> => {
  if (actor.type === "apiKey") return "whenEveryWorkspaceWritable";
  try {
    const allowed = await can(actor, "organization.manage", { type: "organization", id: organizationId });
    return allowed ? "granted" : "denied";
  } catch (error) {
    if (error instanceof ResourceNotFoundError || error instanceof AuthorizationError) return "denied";
    throw error;
  }
};

/**
 * What a v3 link checks the caller's contents write against (ENG-7746, ADR 0096,
 * `assertMayLinkInto`): the organization's workspaces the caller writes, an MCP grant's reach applied, and
 * whether its access covers the whole organization. Read before the link's transaction, in parallel; the
 * link judges them against the directory as its lock shows it.
 */
export const resolveV3DirectoryContentsWriteAccess = async (
  authentication: TV3Authentication,
  organizationId: string
): Promise<TDirectoryContentsWriteAccess> => {
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return { writableWorkspaceIds: [], wholeOrganization: "denied" };

  const organizationWorkspaceIds = prisma.workspace
    .findMany({ where: { organizationId }, select: { id: true } })
    .then((rows) => rows.map(({ id }) => id));
  const [writableWorkspaceIds, wholeOrganization] = await Promise.all([
    lookupAuthorizedWorkspaceIdsAmong(actor, "write", organizationWorkspaceIds),
    resolveWholeOrganization(actor, organizationId),
  ]);
  return { writableWorkspaceIds, wholeOrganization };
};
