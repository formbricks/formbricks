import { logger } from "@formbricks/logger";
import { AUDIT_LOG_ENABLED, AUDIT_LOG_GET_USER_IP } from "@/lib/constants";
import { afterResponse } from "@/lib/request-scope";
import { loggableError } from "@/lib/utils/loggable-error";
import { deepDiff, redactPII } from "@/lib/utils/logger-helpers";
import { sanitizeAuditApiUrl } from "@/modules/ee/audit-logs/lib/api-url";
import {
  UNKNOWN_AUDIT_REQUEST_METADATA,
  getAuditRequestMetadata,
} from "@/modules/ee/audit-logs/lib/request-metadata";
import { logAuditEvent } from "@/modules/ee/audit-logs/lib/service";
import {
  TActor,
  TAuditAction,
  TAuditLogEvent,
  TAuditStatus,
  TAuditTarget,
  UNKNOWN_DATA,
} from "@/modules/ee/audit-logs/types/audit-log";
import type { TAuditRequestMetadata } from "@/modules/ee/audit-logs/types/request-metadata";
import { getIsAuditLogsEnabled } from "@/modules/ee/license-check/lib/utils";

export type TAuditEventInput = {
  action: TAuditAction;
  targetType: TAuditTarget;
  userId: string;
  userType: TActor;
  targetId: string;
  organizationId: string;
  status: TAuditStatus;
  oldObject?: Record<string, unknown> | null;
  newObject?: Record<string, unknown> | null;
  eventId?: string;
  apiUrl?: string;
  /** Server-captured metadata for work that outlives its originating request. */
  requestMetadata?: TAuditRequestMetadata;
};

type TBuildAuditEventInput = TAuditEventInput & {
  requestMetadata: TAuditRequestMetadata;
  // When the audited action happened. Taken by the entry point, since the write itself is deferred.
  timestamp: string;
};

/**
 * Builds an audit event and logs it.
 * Redacts sensitive data from the old and new objects, and reduces `apiUrl` to its route and allowlisted
 * query parameters, before logging. Every entry point goes through here, so callers pass the raw URL.
 * Every exported entry point checks `getIsAuditLogsEnabled` before building or writing an event.
 */
const buildAndLogAuditEvent = ({
  action,
  targetType,
  userId,
  userType,
  targetId,
  organizationId,
  requestMetadata,
  status,
  oldObject,
  newObject,
  eventId,
  apiUrl,
  timestamp,
}: TBuildAuditEventInput) => {
  try {
    let changes: Record<string, unknown> | undefined;

    if (oldObject && newObject) {
      const diff = deepDiff(oldObject, newObject);
      changes = diff && redactPII(diff);
    } else if (newObject) {
      changes = redactPII(newObject);
    } else if (oldObject) {
      changes = redactPII(oldObject);
    }

    const auditEvent: TAuditLogEvent = {
      actor: { id: userId, type: userType },
      action,
      target: { id: targetId, type: targetType },
      timestamp,
      organizationId,
      status,
      ipAddress: AUDIT_LOG_GET_USER_IP ? requestMetadata.ipAddress : UNKNOWN_DATA,
      userAgent: requestMetadata.userAgent,
      apiUrl: sanitizeAuditApiUrl(apiUrl),
      ...(changes ? { changes } : {}),
      ...(status === "failure" && eventId ? { eventId } : {}),
    };

    logAuditEvent(auditEvent);
  } catch (logError) {
    logger.error(loggableError(logError), "Failed to create audit log event");
  }
};

/** Licence checks and writes remain off the response path for request-bound audit entry points. */
const logRequestAuditEvent = async (input: TAuditEventInput, timestamp: string) => {
  try {
    if (!(await getIsAuditLogsEnabled())) return;
    const requestMetadata = input.requestMetadata ?? (await getAuditRequestMetadata());
    buildAndLogAuditEvent({ ...input, requestMetadata, timestamp });
  } catch (err) {
    const { action, targetType, targetId, eventId } = input;
    logger.error(
      { err: loggableError(err), action, targetType, targetId, eventId },
      "Failed to queue audit event"
    );
  }
};

/** Snapshot metadata while headers are readable, before the unprotected background callback. */
export const queueAuditEventBackground = async (input: TAuditEventInput): Promise<void> => {
  const timestamp = new Date().toISOString();
  const requestMetadata =
    input.requestMetadata ??
    (AUDIT_LOG_ENABLED ? await getAuditRequestMetadata() : UNKNOWN_AUDIT_REQUEST_METADATA);
  setImmediate(() => void logRequestAuditEvent({ ...input, requestMetadata }, timestamp));
};

/**
 * Log after the response without delaying it on a licence lookup. The request headers stay readable in
 * the deferred task: Next.js keeps them for `after()` in Route Handlers and Server Functions, and a
 * request scope is carried into it. Outside a request, return a rejection to the caller.
 */
export const queueAuditEvent = (input: TAuditEventInput): Promise<void> => {
  const timestamp = new Date().toISOString();
  return Promise.try(() => afterResponse(() => logRequestAuditEvent(input, timestamp)));
};

/** Workers never read request headers. Deferred user work must pass its captured metadata explicitly. */
export const queueAuditEventWithoutRequest = async (input: TAuditEventInput): Promise<void> => {
  const timestamp = new Date().toISOString();
  if (!(await getIsAuditLogsEnabled())) return;
  buildAndLogAuditEvent({
    ...input,
    requestMetadata: input.requestMetadata ?? UNKNOWN_AUDIT_REQUEST_METADATA,
    timestamp,
  });
};
