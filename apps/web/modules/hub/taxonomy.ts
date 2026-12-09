import "server-only";
import { z } from "zod";
import {
  type FeedbackRecordTopicAssignmentsZodType,
  zFeedbackRecordTopicAssignments,
} from "@formbricks/api-v3-schemas";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError } from "./utils";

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
    return createHubResultFromError(error);
  }
}
