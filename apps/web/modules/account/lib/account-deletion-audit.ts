import "server-only";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";

export const queueAccountDeletionAuditEvent = async ({
  eventId,
  oldUser,
  status,
  targetUserId,
  userId = targetUserId,
}: {
  eventId?: string;
  oldUser?: Record<string, unknown> | null;
  status: "success" | "failure";
  targetUserId: string;
  userId?: string;
}) => {
  try {
    await queueAuditEventBackground({
      action: "deleted",
      targetType: "user",
      userId,
      userType: "user",
      targetId: targetUserId,
      organizationId: UNKNOWN_DATA,
      oldObject: oldUser,
      status,
      ...(eventId ? { eventId } : {}),
    });
  } catch (error) {
    logger.error(
      { err: loggableError(error), targetUserId, userId },
      "Failed to queue account deletion audit event"
    );
  }
};
