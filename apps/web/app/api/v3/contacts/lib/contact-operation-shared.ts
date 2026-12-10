import "server-only";
import type { logger } from "@formbricks/logger";
import {
  type TV3ContactDirectoryContents,
  type TV3ContactDirectoryContentsAccessLevel,
  requireV3ContactDirectoryContentsWrite,
} from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { type InvalidParam, problemUnprocessableContent } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";

/** What the single-contact and the bulk contact operations share: their context, gate and failure mapping. */

export type TV3ContactOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

/** The gate, and for a write the per-workspace budget (`requireV3ContactDirectoryContentsWrite`). */
export const authorizeV3ContactWrite = (
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  { authentication, requestId, instance }: TV3ContactOperationContext
): Promise<Response | TV3ContactDirectoryContents> =>
  requireV3ContactDirectoryContentsWrite(authentication, contactDirectoryId, level, requestId, instance);

export const invalidContact = (
  requestId: string,
  instance: string,
  invalidParams: InvalidParam[]
): Response =>
  problemUnprocessableContent(requestId, "The contact failed validation", {
    invalid_params: invalidParams,
    instance,
  });

/** Anything unexpected, mapped (and logged) the way every v3 operation maps it. */
export const contactOperationFailure = (
  error: unknown,
  operation: string,
  { requestId, instance }: TV3ContactOperationContext,
  log: ReturnType<typeof logger.withContext>
): Response => mapV3ThrownError(error, { log, requestId, instance, operation: `contacts.${operation}` });
