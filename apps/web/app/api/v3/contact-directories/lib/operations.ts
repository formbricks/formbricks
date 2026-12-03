import "server-only";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  buildKeysetPage,
  computeFilterFingerprint,
  decodeKeysetCursor,
} from "@/app/api/v3/lib/keyset-cursor";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemBadRequest,
  problemForbidden,
  problemUnprocessableContent,
  successListResponse,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { ContactDirectoryWorkspacesNotFoundError } from "@/modules/ee/contacts/directories/lib/directory-errors";
import {
  type TContactDirectoryPageCursor,
  createContactDirectory,
  getContactDirectory,
  getContactDirectoryOrganizationId,
  getContactDirectoryTargetedSurveys,
  linkWorkspaceToContactDirectory,
  listContactDirectoriesPage,
  unlinkWorkspaceFromContactDirectory,
  updateContactDirectory,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import type { TContactDirectoryTargetedSurveys } from "@/modules/ee/contacts/directories/types";
import { queuePausedSurveyAudits } from "./audit";
import { contactDirectoryErrorToProblem } from "./errors";
import type {
  TV3ContactDirectoryListQuery,
  TV3CreateContactDirectoryBody,
  TV3PatchContactDirectoryBody,
  TV3UnlinkContactDirectoryWorkspaceQuery,
} from "./schemas";
import { linkedWorkspaceIds, resolveV3TargetedSurveysViewer } from "./targeted-surveys-viewer";

/**
 * The v3 contact directory operations (ADR 0065). The REST routes and the MCP tools both call them, so
 * every outcome is a `Response`, never a throw.
 *
 * Order, for every operation: the Contact directories permission in the directory's organization (and,
 * for a create that links workspaces, manage on each), then the Contacts licence, then the data. An
 * unknown directory, one in an organization the caller can't reach, and a refused permission all answer
 * the same 403, so directory ids can't be probed. The responses describe directories, never the contacts
 * in them: those follow workspace permissions.
 *
 * The writes are the contact directory service's, the one behind `/api/internal/contact-directories`, so
 * its rules (a name unique whatever its case, a workspace in one directory at most, archive only without
 * workspaces) are never restated here; `contactDirectoryErrorToProblem` maps them for both APIs.
 */

export type TV3ContactDirectoryOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TLog = ReturnType<typeof logger.withContext>;

const contactDirectoryLocation = (contactDirectoryId: string): string =>
  `/api/v3/contact-directories/${contactDirectoryId}`;

/**
 * The Contact directories permission at `level` in the directory's organization, then `authorizeMore` (a
 * further check, such as manage on a workspace), then the licence. The organization comes from the
 * directory, never from the caller; an unknown directory answers the 403 a refused permission does. The
 * licence comes last, so a caller refused anywhere before it never learns the organization's plan.
 */
const authorizeContactDirectory = async (
  contactDirectoryId: string,
  level: "read" | "write",
  { authentication, requestId, instance }: TV3ContactDirectoryOperationContext,
  log: TLog,
  authorizeMore?: (organizationId: string) => Promise<Response | null>
): Promise<Response | { organizationId: string }> => {
  const organizationId = await getContactDirectoryOrganizationId(contactDirectoryId);
  if (!organizationId) {
    log.warn({ statusCode: 403 }, "Contact directory not found");
    return problemForbidden(requestId, undefined, instance);
  }

  const access = await requireV3ContactDirectoriesAccess(
    authentication,
    organizationId,
    level,
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  const refused = authorizeMore ? await authorizeMore(organizationId) : null;
  if (refused) return refused;

  const notEntitled = await assertV3ContactsEnabled(organizationId, requestId, instance);
  if (notEntitled) return notEntitled;

  return { organizationId };
};

/** The directory as it reads after a write; a directory gone since (its organization deleted) is a 403. */
const respondWithDirectory = async (
  organizationId: string,
  contactDirectoryId: string,
  { requestId, instance }: TV3ContactDirectoryOperationContext
): Promise<Response> => {
  const directory = await getContactDirectory(organizationId, contactDirectoryId);
  if (!directory) return problemForbidden(requestId, undefined, instance);
  return successResponse(directory, { requestId });
};

/** A rule of the directory service broken (409, 422, 403), or the standard mapping for anything else. */
const mapWriteError = (
  error: unknown,
  {
    log,
    requestId,
    instance,
    operation,
  }: { log: TLog; requestId: string; instance: string; operation: string }
): Response => {
  const problem = contactDirectoryErrorToProblem(error, requestId, instance);
  if (problem) {
    log.warn(
      { statusCode: problem.status, errorCode: error instanceof Error ? error.name : undefined },
      "Contact directory write refused"
    );
    return problem;
  }
  return mapV3ThrownError(error, { log, requestId, instance, operation });
};

const CONTACT_DIRECTORIES_CURSOR_KIND = "contactDirectories";
const CONTACT_DIRECTORIES_SORT = "createdAt";

/** Resolves a caller's cursor, or answers the 400 naming it. */
const readCursor = (
  raw: string | undefined,
  fp: string,
  { requestId, instance }: TV3ContactDirectoryOperationContext
): TContactDirectoryPageCursor | null | Response => {
  if (!raw) return null;
  try {
    const cursor = decodeKeysetCursor(raw, {
      kind: CONTACT_DIRECTORIES_CURSOR_KIND,
      sortBy: CONTACT_DIRECTORIES_SORT,
      fp,
    });
    return { createdAt: new Date(cursor.value), id: cursor.id };
  } catch (error) {
    const reason = error instanceof InvalidInputError ? error.message : "The cursor is invalid.";
    return problemBadRequest(requestId, "Invalid query parameters", {
      instance,
      invalid_params: [{ name: "cursor", reason }],
    });
  }
};

/**
 * `GET /api/v3/contact-directories?organizationId=` → 200 `{ data, meta: { limit, nextCursor } }`: the
 * organization's directories, archived ones included, oldest first.
 */
export async function listV3ContactDirectories({
  query,
  ...context
}: TV3ContactDirectoryOperationContext & { query: TV3ContactDirectoryListQuery }): Promise<Response> {
  const { authentication, requestId, instance } = context;
  const log = logger.withContext({ requestId, organizationId: query.organizationId });

  try {
    const access = await requireV3ContactDirectoriesAccess(
      authentication,
      query.organizationId,
      "read",
      requestId,
      instance
    );
    if (access instanceof Response) return access;

    const notEntitled = await assertV3ContactsEnabled(access.organizationId, requestId, instance);
    if (notEntitled) return notEntitled;

    const fp = computeFilterFingerprint({ organizationId: access.organizationId });
    const after = readCursor(query.cursor, fp, context);
    if (after instanceof Response) return after;

    const rows = await listContactDirectoriesPage({
      organizationId: access.organizationId,
      limit: query.limit,
      after,
    });
    const { page, nextCursor } = buildKeysetPage({
      rows,
      limit: query.limit,
      kind: CONTACT_DIRECTORIES_CURSOR_KIND,
      sortBy: CONTACT_DIRECTORIES_SORT,
      fp,
      sortValue: (directory) => new Date(directory.createdAt),
    });

    return successListResponse(page, { limit: query.limit, nextCursor }, { requestId });
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "contactDirectories.list" });
  }
}

/** `GET /api/v3/contact-directories/{contactDirectoryId}` → 200 `{ data }`. */
export async function getV3ContactDirectory({
  contactDirectoryId,
  ...context
}: TV3ContactDirectoryOperationContext & { contactDirectoryId: string }): Promise<Response> {
  const { requestId, instance } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const authorized = await authorizeContactDirectory(contactDirectoryId, "read", context, log);
    if (authorized instanceof Response) return authorized;

    return await respondWithDirectory(authorized.organizationId, contactDirectoryId, context);
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "contactDirectories.get" });
  }
}

/**
 * `POST /api/v3/contact-directories` → 201 `{ data }` with `Location`: a directory with the default
 * attribute keys, linked to the workspaces named. Each of those needs manage, checked in one lookup
 * whatever their count; an unknown one, one of another organization and one the caller can't manage all
 * answer the same 403.
 */
export async function createV3ContactDirectory({
  body,
  ...context
}: TV3ContactDirectoryOperationContext & { body: TV3CreateContactDirectoryBody }): Promise<Response> {
  const { authentication, requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, organizationId: body.organizationId });
  const workspaceIds = [...new Set(body.workspaceIds ?? [])];

  try {
    const access = await requireV3ContactDirectoriesAccess(
      authentication,
      body.organizationId,
      "write",
      requestId,
      instance
    );
    if (access instanceof Response) return access;
    const { organizationId } = access;
    if (auditLog) auditLog.organizationId = organizationId;

    if (workspaceIds.length > 0) {
      const actor = getV3AuthorizationActor(authentication);
      const managed = actor
        ? await lookupAuthorizedWorkspaceIdsAmong(actor, "manage", Promise.resolve(workspaceIds))
        : [];
      if (managed.length !== workspaceIds.length) {
        log.warn({ statusCode: 403 }, "Workspaces to link are not all managed by the caller");
        return problemForbidden(requestId, undefined, instance);
      }
    }

    const notEntitled = await assertV3ContactsEnabled(organizationId, requestId, instance);
    if (notEntitled) return notEntitled;

    const { id } = await createContactDirectory({
      organizationId,
      name: body.name,
      matchingKey: body.matchingKey,
      workspaceIds,
    });
    const directory = await getContactDirectory(organizationId, id);
    if (!directory) return problemForbidden(requestId, undefined, instance);

    if (auditLog) {
      auditLog.targetId = id;
      auditLog.newObject = {
        name: directory.name,
        matchingKey: directory.matchingKey,
        workspaceIds: directory.workspaces.map((workspace) => workspace.id),
      };
    }

    return createdResponse(directory, { location: contactDirectoryLocation(id), requestId });
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: "contactDirectories.create" });
  }
}

/**
 * `matchingKey` and `isArchived` sent back as the directory holds them change nothing; any other value is
 * a `read_only_field` (the surveys' rule, ENG-3069). Neither is ever written by a PATCH, so reading them
 * before the write's lock is enough: a directory archived meanwhile is still only renamed.
 */
const findReadOnlyChanges = async (
  organizationId: string,
  contactDirectoryId: string,
  { matchingKey, isArchived }: TV3PatchContactDirectoryBody
): Promise<InvalidParam[] | null> => {
  if (matchingKey === undefined && isArchived === undefined) return [];
  const directory = await getContactDirectory(organizationId, contactDirectoryId);
  if (!directory) return null;

  const issues: InvalidParam[] = [];
  if (matchingKey !== undefined && matchingKey !== directory.matchingKey) {
    issues.push({
      name: "matchingKey",
      reason: "The matching key is set when the contact directory is created and never changes.",
      code: "read_only_field",
      identifier: matchingKey,
    });
  }
  if (isArchived !== undefined && isArchived !== directory.isArchived) {
    issues.push({
      name: "isArchived",
      reason: "Archive or restore the contact directory with POST …/archive or POST …/restore.",
      code: "read_only_field",
    });
  }
  return issues;
};

/** Audits a directory save with the service's before and after, read under the directory's lock. */
const auditChange = (
  auditLog: TV3AuditLog | undefined,
  change: Awaited<ReturnType<typeof updateContactDirectory>>
): void => {
  if (!auditLog) return;
  auditLog.oldObject = change.previous;
  auditLog.newObject = change.next;
};

/**
 * `PATCH /api/v3/contact-directories/{contactDirectoryId}` → 200 `{ data }`: renames the directory. An
 * empty body changes nothing; `expectedUpdatedAt` is checked under the directory's lock either way.
 */
export async function patchV3ContactDirectory({
  contactDirectoryId,
  body,
  ...context
}: TV3ContactDirectoryOperationContext & {
  contactDirectoryId: string;
  body: TV3PatchContactDirectoryBody;
}): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });
  if (auditLog) auditLog.targetId = contactDirectoryId;

  try {
    const authorized = await authorizeContactDirectory(contactDirectoryId, "write", context, log);
    if (authorized instanceof Response) return authorized;
    const { organizationId } = authorized;
    if (auditLog) auditLog.organizationId = organizationId;

    const readOnly = await findReadOnlyChanges(organizationId, contactDirectoryId, body);
    if (!readOnly) return problemForbidden(requestId, undefined, instance);
    if (readOnly.length > 0) {
      log.warn({ statusCode: 422 }, "Contact directory read-only field changed");
      return problemUnprocessableContent(requestId, "Only the name of a contact directory can be changed", {
        instance,
        invalid_params: readOnly,
      });
    }

    const change = await updateContactDirectory({
      organizationId,
      directoryId: contactDirectoryId,
      name: body.name,
      expectedUpdatedAt: body.expectedUpdatedAt === undefined ? undefined : new Date(body.expectedUpdatedAt),
    });
    auditChange(auditLog, change);

    return await respondWithDirectory(organizationId, contactDirectoryId, context);
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: "contactDirectories.patch" });
  }
}

/** Archive and restore: authorize, set the archive state through the service, audit, return the directory. */
const runLifecycleOperation = async (
  { contactDirectoryId, ...context }: TV3ContactDirectoryOperationContext & { contactDirectoryId: string },
  operation: "archive" | "restore"
): Promise<Response> => {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });
  if (auditLog) auditLog.targetId = contactDirectoryId;

  try {
    const authorized = await authorizeContactDirectory(contactDirectoryId, "write", context, log);
    if (authorized instanceof Response) return authorized;
    const { organizationId } = authorized;
    if (auditLog) auditLog.organizationId = organizationId;

    // ADR 0064: archiving refuses a directory with workspaces (409) and never unlinks one; restoring
    // links none. Either one on a directory already in that state changes nothing.
    const change = await updateContactDirectory({
      organizationId,
      directoryId: contactDirectoryId,
      isArchived: operation === "archive",
    });
    auditChange(auditLog, change);

    return await respondWithDirectory(organizationId, contactDirectoryId, context);
  } catch (error) {
    return mapWriteError(error, { log, requestId, instance, operation: `contactDirectories.${operation}` });
  }
};

/** `POST /api/v3/contact-directories/{contactDirectoryId}/archive` → 200 `{ data }`. */
export const archiveV3ContactDirectory = (
  params: TV3ContactDirectoryOperationContext & { contactDirectoryId: string }
): Promise<Response> => runLifecycleOperation(params, "archive");

/** `POST /api/v3/contact-directories/{contactDirectoryId}/restore` → 200 `{ data }`. */
export const restoreV3ContactDirectory = (
  params: TV3ContactDirectoryOperationContext & { contactDirectoryId: string }
): Promise<Response> => runLifecycleOperation(params, "restore");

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

    const change = await unlinkWorkspaceFromContactDirectory({
      organizationId,
      directoryId: contactDirectoryId,
      workspaceId,
      targetedSurveys: query.targetedSurveys,
      viewer: await resolveV3TargetedSurveysViewer(
        context.authentication,
        organizationId,
        Promise.resolve([workspaceId])
      ),
    });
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
    const viewer = await resolveV3TargetedSurveysViewer(
      context.authentication,
      organizationId,
      linkedWorkspaceIds(organizationId, contactDirectoryId)
    );
    const targeted = await getContactDirectoryTargetedSurveys(organizationId, contactDirectoryId, viewer);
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
