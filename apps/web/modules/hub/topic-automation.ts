import "server-only";
import { z } from "zod";
import { type TopicAutomationZodType, zTopicAutomation } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/app/api/v3/lib/loggable-error";
import { getHubClient } from "./hub-client";
import { type HubResult, NO_CONFIG_ERROR, createHubResultFromError, getErrorStatus } from "./utils";

const ZSettings = z.object({
  tenant_id: z.string(),
  updated_at: z.string().datetime({ offset: true }).nullable(),
  settings: z.object({
    taxonomy_automation_enabled: z.boolean().nullable().optional(),
  }),
});

/** Changes compare the exact last-read settings timestamp and update only Topic automation. */
export async function taxonomyAutomation(
  tenantId: string,
  requestId: string,
  change?: { enabled: boolean; expectedUpdatedAt: string | null }
): Promise<HubResult<TopicAutomationZodType>> {
  const client = getHubClient();
  if (!client) return { data: null, error: NO_CONFIG_ERROR };
  try {
    const options = {
      url: "/v1/tenants/{tenant_id}/settings",
      path: { tenant_id: tenantId },
      security: [{ scheme: "bearer" as const, type: "http" as const }],
      throwOnError: true as const,
    };
    const { data } =
      change === undefined
        ? await client.get({ ...options, headers: { "X-Request-ID": requestId } })
        : await client.patch({
            ...options,
            body: {
              taxonomy_automation_enabled: change.enabled,
              taxonomy_automation_expected_updated_at: change.expectedUpdatedAt,
            },
            headers: { "X-Request-ID": requestId, "Content-Type": "application/merge-patch+json" },
          });
    const settings = ZSettings.parse(data);
    if (settings.tenant_id !== tenantId) throw new Error("Hub returned another dataset's automation policy");
    return {
      data: zTopicAutomation.parse({
        enabled: settings.settings.taxonomy_automation_enabled ?? false,
        updatedAt: settings.updated_at,
      }),
      error: null,
    };
  } catch (error) {
    logger.error(
      {
        requestId,
        tenantId,
        operation: "taxonomy.automation",
        hubStatus: getErrorStatus(error),
        ...loggableError(error),
      },
      "Hub Topic automation request failed"
    );
    return createHubResultFromError(error);
  }
}
