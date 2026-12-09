import "server-only";
import { z } from "zod";
import {
  type FeedbackRecordTopicAssignmentsZodType,
  zFeedbackRecordTopicAssignments,
} from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

const ZAssignmentsEnvelope = z.strictObject({ data: zFeedbackRecordTopicAssignments });

/** The released Hub SDK transport supplies auth, bounded retry/timeout and error conversion. */
export async function getFeedbackRecordTopicAssignments(
  tenantId: string,
  recordId: string,
  requestId: string
): Promise<HubResult<FeedbackRecordTopicAssignmentsZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: `/v1/feedback-records/${encodeURIComponent(recordId)}/taxonomy/assignments`,
      query: { tenant_id: tenantId },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    return { data: ZAssignmentsEnvelope.parse(data).data, error: null };
  } catch (error) {
    const hubStatus = getErrorStatus(error);
    const fields = {
      requestId,
      tenantId,
      recordId,
      operation: "taxonomy.assignments.read",
      hubStatus,
      ...loggableError(error),
    };
    if (hubStatus === 404) logger.debug(fields, "Hub topic assignments not found");
    else logger.error(fields, "Hub topic assignment read failed");
    return createHubResultFromError(error);
  }
}
