import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { noContentResponse, problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { ContactDirectoryWorkspacesNotFoundError } from "@/modules/ee/contacts/directories/lib/directory-errors";
import {
  getContactDirectoryTargetedSurveys,
  linkWorkspaceToContactDirectory,
  unlinkWorkspaceFromContactDirectory,
} from "@/modules/ee/contacts/directories/lib/directory-workspace-links";
import type { TContactDirectoryTargetedSurveys } from "@/modules/ee/contacts/directories/types";
import { queuePausedSurveyAudits } from "./audit";
import {
  type TLog,
  type TV3ContactDirectoryOperationContext,
  auditChange,
  authorizeContactDirectory,
  mapWriteError,
  respondWithDirectory,
} from "./operation-shared";
import type { TV3UnlinkContactDirectoryWorkspaceQuery } from "./schemas";
import { resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";

/**
 * The v3 operations on a contact directory's workspaces (ADR 0063, ADR 0065): link one, unlink one, and
 * list the surveys an unlink would cut off. Authorized as the directory operations are
 * (`operation-shared.ts`), plus manage on the workspace a link or unlink names.
 */

/**
 * Manage on the workspace, which must belong to the directory's organization. A workspace the caller
 * can't manage, an unknown one and one of another organization all answer the same 403, so neither
 * workspace ids nor their organizations can be probed.
 */
const requireWorkspaceToLink =
  (
    workspaceId: string,
    { authentication, requestId, instance }: TV3ContactDirectoryOperationContext,
    log: TLog
  ) =>
  async (organizationId: string): Promise<Response | null> => {
    const access = await requireV3WorkspaceAccess(authentication, workspaceId, "manage", requestId, instance);
    if (access instanceof Response) return access;
    if (access.organizationId !== organizationId) {
      log.warn({ statusCode: 403 }, "Workspace is in another organization than the contact directory");
      return problemForbidden(requestId, undefined, instance);
    }
    return null;
  };

/** The workspaces linked to a directory of the organization. */
const linkedWorkspaceIds = (
  organizationId: string,
  contactDirectoryId: string
): Promise<ReadonlyArray<string>> =>
  prisma.workspace
    .findMany({ where: { organizationId, contactDirectoryId }, select: { id: true } })
    .then((rows) => rows.map(({ id }) => id));

/**
 * The directory's linked workspaces the caller holds write on, an MCP grant's reach applied: the access
 * `requireV3ContactDirectoryContents` resolves for a contents write. Read before the link's transaction;
 * the link checks them against the workspaces it finds under the directory's lock.
 */
const contentsWritableWorkspaceIds = async (
  authentication: TV3Authentication,
  organizationId: string,
  contactDirectoryId: string
): Promise<ReadonlyArray<string>> => {
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return [];
  return lookupAuthorizedWorkspaceIdsAmong(
    actor,
    "write",
    linkedWorkspaceIds(organizationId, contactDirectoryId)
  );
};

type TWorkspaceLinkParams = TV3ContactDirectoryOperationContext & {
  contactDirectoryId: string;
  workspaceId: string;
};

/**
 * `PUT /api/v3/contact-directories/{contactDirectoryId}/workspaces/{workspaceId}` → 200 `{ data }`: links
 * the workspace, leaving the directory's other workspaces linked, and answers the directory. Needs
 * Contact directories write and manage on the workspace, and for a directory with workspaces write on one
 * of them (ENG-7746, ADR 0065): the contents write the link would otherwise grant through the new
 * workspace, checked under the directory's lock. A workspace that uses another directory, an archived
 * directory and a workspace bringing contacts that would merge are the service's 409s; linking a
 * workspace the directory already has changes nothing, so a retry is safe.
 */
export async function linkV3ContactDirectoryWorkspace({
  contactDirectoryId,
  workspaceId,
  ...context
}: TWorkspaceLinkParams): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, workspaceId });
  if (auditLog) auditLog.targetId = contactDirectoryId;

  try {
    const authorized = await authorizeContactDirectory(
      contactDirectoryId,
      "write",
      context,
      log,
      requireWorkspaceToLink(workspaceId, context, log)
    );
    if (authorized instanceof Response) return authorized;
    const { organizationId } = authorized;
    if (auditLog) auditLog.organizationId = organizationId;

    const change = await linkWorkspaceToContactDirectory({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      writableWorkspaceIds: await contentsWritableWorkspaceIds(
        context.authentication,
        organizationId,
        contactDirectoryId
      ),
    });
    auditChange(auditLog, change);

    return await respondWithDirectory(organizationId, contactDirectoryId, context);
  } catch (error) {
    // The workspace was authorized in the directory's organization, so only a workspace deleted since
    // lands here: the 403 an unknown one answers, not the 422 the app's full-list save gives.
    if (error instanceof ContactDirectoryWorkspacesNotFoundError) {
      log.warn({ statusCode: 403 }, "Workspace to link not found");
      return problemForbidden(requestId, undefined, instance);
    }
    return mapWriteError(error, { log, requestId, instance, operation: "contactDirectories.linkWorkspace" });
  }
}

/**
 * `DELETE /api/v3/contact-directories/{contactDirectoryId}/workspaces/{workspaceId}` → 204: unlinks the
 * workspace, which only clears its link (ADR 0063). While surveys of the workspace target the directory,
 * `targetedSurveys` decides: `pause` pauses them in the same transaction (each audited as a survey
 * update), `keep` leaves them; without it the answer is a 409 listing them, checked under the workspace's
 * lock. Unlinking a workspace the directory doesn't have changes nothing.
 */
export async function unlinkV3ContactDirectoryWorkspace({
  contactDirectoryId,
  workspaceId,
  query,
  ...context
}: TWorkspaceLinkParams & { query: TV3UnlinkContactDirectoryWorkspaceQuery }): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, workspaceId });
  if (auditLog) auditLog.targetId = contactDirectoryId;

  try {
    const authorized = await authorizeContactDirectory(
      contactDirectoryId,
      "write",
      context,
      log,
      requireWorkspaceToLink(workspaceId, context, log)
    );
    if (authorized instanceof Response) return authorized;
    const { organizationId } = authorized;
    if (auditLog) auditLog.organizationId = organizationId;

    const target = { organizationId, directoryId: contactDirectoryId, workspaceId };
    // The viewer only shapes the refusal, so it is resolved only when the unlink can refuse.
    const change = await unlinkWorkspaceFromContactDirectory(
      query.targetedSurveys === undefined
        ? {
            ...target,
            viewer: await resolveV3TargetedSurveysViewer(context.authentication, organizationId, [
              workspaceId,
            ]),
          }
        : { ...target, targetedSurveys: query.targetedSurveys }
    );
    auditChange(auditLog, change);
    await queuePausedSurveyAudits(auditLog, change.next.pausedSurveyIds, requestId, log);

    return noContentResponse({ requestId });
  } catch (error) {
    return mapWriteError(error, {
      log,
      requestId,
      instance,
      operation: "contactDirectories.unlinkWorkspace",
    });
  }
}

/**
 * The service's list in v3's words: a scheduled survey is `paused`, as v3 surveys report it (only
 * scheduled ones are listed among the paused).
 */
const serializeTargetedSurveys = (targeted: TContactDirectoryTargetedSurveys) => ({
  workspaces: targeted.workspaces.map(({ workspaceId, surveys, totalCount, hiddenCount }) => ({
    workspaceId,
    surveys: surveys.map(({ id, name, status }) => ({
      id,
      name,
      status: status === "scheduled" ? ("paused" as const) : status,
    })),
    totalCount,
    hiddenCount,
  })),
});

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/targeted-surveys` → 200 `{ data }`: for each linked
 * workspace, the surveys its unlinking would cut off, the first 100 by name and their count. Contact
 * directories read, as for the directory itself; only surveys the caller could read anyway are named
 * (`resolveV3TargetedSurveysViewer`), the others counted in `hiddenCount`.
 */
export async function listV3ContactDirectoryTargetedSurveys({
  contactDirectoryId,
  ...context
}: TV3ContactDirectoryOperationContext & { contactDirectoryId: string }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const authorized = await authorizeContactDirectory(contactDirectoryId, "read", context, log);
    if (authorized instanceof Response) return authorized;

    const { organizationId } = authorized;
    const targeted = await getContactDirectoryTargetedSurveys(organizationId, contactDirectoryId, (ids) =>
      resolveV3TargetedSurveysViewer(context.authentication, organizationId, ids)
    );
    if (!targeted) return problemForbidden(requestId, undefined, instance);

    return successResponse(serializeTargetedSurveys(targeted), { requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      log,
      requestId,
      instance,
      operation: "contactDirectories.listTargetedSurveys",
    });
  }
}
