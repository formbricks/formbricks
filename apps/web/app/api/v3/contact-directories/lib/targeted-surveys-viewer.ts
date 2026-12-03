import "server-only";
import { prisma } from "@formbricks/database";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveV3SurveyTargetingActor } from "@/app/api/v3/surveys/visibility-context";
import { ignoringMcpReachDenials } from "@/lib/authorization/context";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import type { TTargetedSurveysViewer } from "@/modules/ee/contacts/directories/lib/directory-workspace-links";

/**
 * Who a contact directory's targeted surveys are listed for (ENG-7746): the caller as every survey read
 * resolves them — a session or MCP grant's user, or an API key — so the list and the unlink refusal name
 * only surveys the caller could read anyway, and count the others. Contact directories read is not survey
 * read: an API key can hold it with no workspace at all.
 *
 * - visibility: `resolveSurveyActorContext` (ENG-3282), the same one the survey list applies;
 * - workspaces: read on each of `candidateWorkspaceIds`, an MCP grant's reach applied.
 *
 * Both are probes that shape the answer, not access to what was asked for (that was Contact directories
 * on the organization), so a grant that reaches none of the workspaces only hides their surveys instead
 * of turning the call into not found. Fails closed: without an actor, nothing is readable.
 */
export async function resolveV3TargetedSurveysViewer(
  authentication: TV3Authentication,
  organizationId: string,
  candidateWorkspaceIds: Promise<ReadonlyArray<string>>
): Promise<TTargetedSurveysViewer> {
  const actor = getV3AuthorizationActor(authentication);
  const [actorContext, readableWorkspaceIds] = await Promise.all([
    resolveV3SurveyTargetingActor(authentication, organizationId),
    actor
      ? ignoringMcpReachDenials(() => lookupAuthorizedWorkspaceIdsAmong(actor, "read", candidateWorkspaceIds))
      : Promise.resolve([]),
  ]);
  return { actor: actorContext, readableWorkspaceIds };
}

/** The workspaces linked to a directory of the organization: the candidates a viewer may read. */
export const linkedWorkspaceIds = (
  organizationId: string,
  contactDirectoryId: string
): Promise<ReadonlyArray<string>> =>
  prisma.workspace
    .findMany({ where: { organizationId, contactDirectoryId }, select: { id: true } })
    .then((rows) => rows.map(({ id }) => id));
