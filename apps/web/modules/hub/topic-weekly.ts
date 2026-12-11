import "server-only";
import {
  type GetTaxonomyWeeklyAdditionsV3QueryZodType,
  type TopicWeeklyAdditionsZodType,
  zTopicWeeklyAdditions,
} from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

export async function getTaxonomyWeeklyAdditions(
  tenantId: string,
  query: Pick<GetTaxonomyWeeklyAdditionsV3QueryZodType, "jobId" | "after" | "limit">,
  requestId: string
): Promise<HubResult<TopicWeeklyAdditionsZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const { data } = await client.get({
      url: "/v1/taxonomy/weekly-additions",
      query: { tenant_id: tenantId, job_id: query.jobId, after: query.after, limit: query.limit },
      headers: { "X-Request-ID": requestId },
      security: [{ scheme: "bearer", type: "http" }],
      throwOnError: true,
    });
    return { data: zTopicWeeklyAdditions.parse(data), error: null };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.weekly.read",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub weekly Topic notice read failed"
    );
    return createHubResultFromError(error);
  }
}
