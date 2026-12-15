import "server-only";
import { logger } from "@formbricks/logger";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";

/**
 * A directory save that unlinked a workspace and paused its targeted surveys also changed those surveys:
 * each gets its own "updated" entry, by the same actor and in the same organization as the save's own
 * entry, so the survey's history shows who paused it. One helper for the app's route and the v3 unlink.
 */
export const queuePausedSurveyAudits = async (
  auditLog: TV3AuditLog | undefined,
  pausedSurveyIds: readonly string[],
  requestId: string,
  log: ReturnType<typeof logger.withContext>
): Promise<void> => {
  if (!auditLog || pausedSurveyIds.length === 0) return;
  await Promise.all(
    pausedSurveyIds.map((surveyId) =>
      queueV3AuditLog(
        {
          ...auditLog,
          eventId: undefined,
          action: "updated",
          targetType: "survey",
          targetId: surveyId,
          status: "success",
          oldObject: undefined,
          newObject: { status: "paused", publishOn: null },
        },
        requestId,
        log
      )
    )
  );
};
