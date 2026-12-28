import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { requireUnifyFeedbackWorkspaceAccess } from "@/app/api/v3/lib/feedback-access";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { cache } from "@/lib/cache";
import { getFeedbackDirectoriesByWorkspaceId } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import {
  ENRICHMENT_POLL_INTERVAL_MS,
  type TEnrichmentStatusResponse,
  totalPendingEnrichments,
} from "@/modules/ee/unify-feedback/enrichment-status/lib/enrichment";
import { getEnrichmentStatus } from "@/modules/hub/service";
import type { EnrichmentStatusResponse } from "@/modules/hub/types";
import { aggregateEnrichmentStatus } from "./aggregate";

/**
 * How long one workspace's aggregate is reused (ENG-8010). Every open tab polls this route each
 * `ENRICHMENT_POLL_INTERVAL_MS`, and each request re-counts live Hub aggregates for every directory; kept no
 * longer than one poll interval, the viewers of a workspace share one count per interval while each of them
 * still sees progress at the cadence the indicator promises.
 */
export const ENRICHMENT_STATUS_CACHE_TTL_MS = ENRICHMENT_POLL_INTERVAL_MS;

/**
 * Enrichment progress for every feedback directory assigned to a workspace.
 *
 * The Hub authenticates with a single shared API key and trusts the `tenant_id` it is handed, so the
 * authorization has to happen here: workspace access plus the `feedbackDirectories` entitlement, then
 * the tenant ids are read off the workspace's own directories. Nothing tenant-identifying comes from
 * the caller.
 *
 * The access check runs on every request; only what follows it is read from the cache, keyed on the
 * workspace the check resolved, so a cached count never lets a caller skip it.
 *
 * The indicator is a non-critical enhancement above the records table, so a Hub that is down or
 * unconfigured degrades to `unavailable: true` with a 200 rather than erroring — the client reads that
 * flag to render nothing and stop polling, exactly as the taxonomy fields read does.
 *
 * Only an answer with work pending is cached: it is the one answer that keeps clients polling, so a client
 * always asks again after the entry expires. An `unavailable` or nothing-pending answer stops the poll, and
 * the next request after that (a remount, or the CSV import's invalidation) must see the Hub live, or a
 * new backlog stays dark.
 */
export async function getV3EnrichmentStatus(params: {
  authentication: TV3Authentication;
  workspaceId: string;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  const { authentication, workspaceId, requestId, instance } = params;

  const context = await requireUnifyFeedbackWorkspaceAccess(
    authentication,
    workspaceId,
    "read",
    requestId,
    instance
  );
  if (context instanceof Response) return context;

  const key = createCacheKey.hub.enrichmentStatus(context.workspaceId);
  const cached = await cache.get<TEnrichmentStatusResponse>(key);
  if (cached.ok && cached.data) {
    return successResponse(cached.data satisfies TEnrichmentStatusResponse, { requestId });
  }

  const status = await countEnrichmentStatus(context.workspaceId);
  // With the cache down, `get` already failed: count every time rather than try to write.
  if (cached.ok && !status.unavailable && totalPendingEnrichments(status.enrichments) > 0) {
    await cache.set(key, status, ENRICHMENT_STATUS_CACHE_TTL_MS);
  }

  return successResponse(status satisfies TEnrichmentStatusResponse, { requestId });
}

const countEnrichmentStatus = async (workspaceId: string): Promise<TEnrichmentStatusResponse> => {
  const directories = await getFeedbackDirectoriesByWorkspaceId(workspaceId);
  if (directories.length === 0) return { enrichments: [], unavailable: false };

  const results = await Promise.all(directories.map((directory) => getEnrichmentStatus(directory.id)));

  // A directory that failed is left out rather than counted as zero — folding a failure in as "nothing
  // done yet" would invent a backlog. If every directory failed there is nothing to show at all.
  const statuses = results
    .map((result) => result.data)
    .filter((data): data is EnrichmentStatusResponse => data !== null);

  if (statuses.length === 0) return { enrichments: [], unavailable: true };

  return { enrichments: aggregateEnrichmentStatus(statuses), unavailable: false };
};
