import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { type TAuditLogEvent, ZAuditLogEventSchema } from "@/modules/ee/audit-logs/types/audit-log";

const validateEvent = (event: TAuditLogEvent): void => {
  const result = ZAuditLogEventSchema.safeParse(event);
  if (!result.success) {
    throw new Error(`Invalid audit log event: ${result.error.message}`);
  }
};

export const logAuditEvent = (event: TAuditLogEvent): void => {
  try {
    validateEvent(event);
    // Scalar aliases remain directly searchable across log transports without flattening nested fields.
    logger.audit({
      ...event,
      actorId: event.actor.id,
      actorType: event.actor.type,
      targetId: event.target.id,
      targetType: event.target.type,
    });
  } catch (error) {
    // Log error to application logger but don't throw
    // This ensures audit logging failures don't break the application
    logger.error(loggableError(error), "Failed to log audit event");
  }
};
