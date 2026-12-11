import "server-only";
import type { logger } from "@formbricks/logger";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import { problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import {
  getContactDirectory,
  getContactDirectoryOrganizationId,
  type updateContactDirectory,
} from "@/modules/ee/contacts/directories/lib/directory-service";
import { contactDirectoryErrorToProblem } from "./errors";

/**
 * What the v3 contact directory operations share (`operations.ts`, `workspace-link-operations.ts`): their
 * context, the authorization order, the directory a write answers, and how a write's refusal and its
 * change are reported.
 */

export type TV3ContactDirectoryOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

export type TLog = ReturnType<typeof logger.withContext>;

/**
 * The Contact directories permission at `level` in the directory's organization, then `authorizeMore` (a
 * further check, such as manage on a workspace), then the licence. The organization comes from the
 * directory, never from the caller; an unknown directory answers the 403 a refused permission does. The
 * licence comes last, so a caller refused anywhere before it never learns the organization's plan.
 */
export const authorizeContactDirectory = async (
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
export const respondWithDirectory = async (
  organizationId: string,
  contactDirectoryId: string,
  { requestId, instance }: TV3ContactDirectoryOperationContext
): Promise<Response> => {
  const directory = await getContactDirectory(organizationId, contactDirectoryId);
  if (!directory) return problemForbidden(requestId, undefined, instance);
  return successResponse(directory, { requestId });
};

/** A rule of the directory service broken (409, 422, 403), or the standard mapping for anything else. */
export const mapWriteError = (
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

/** Audits a directory save with the service's before and after, read under the directory's lock. */
export const auditChange = (
  auditLog: TV3AuditLog | undefined,
  change: Awaited<ReturnType<typeof updateContactDirectory>>
): void => {
  if (!auditLog) return;
  auditLog.oldObject = change.previous;
  auditLog.newObject = change.next;
};
