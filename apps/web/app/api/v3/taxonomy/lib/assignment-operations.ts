import "server-only";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getFeedbackRecordTopicAssignments } from "@/modules/hub/taxonomy";
import { requireTopicDirectoryAccess } from "./access";

export type TTopicAssignmentParams = {
  authentication: TV3Authentication;
  workspaceId: string;
  datasetId: string;
  recordId: string;
  requestId: string;
  instance: string;
};

export async function getV3FeedbackRecordTopicAssignments(params: TTopicAssignmentParams): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess(params);
    if (!access.ok) return access.response;
    const result = await getFeedbackRecordTopicAssignments(
      access.tenantId,
      params.recordId,
      params.requestId
    );
    if (result.error || !result.data) {
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Feedback record", resourceId: params.recordId },
      });
    }
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.assignments.read",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}
