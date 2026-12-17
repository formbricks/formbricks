import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { cache } from "@/lib/cache";
import { getFeedbackDirectoriesByWorkspaceId } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { listFeedbackRecords } from "@/modules/hub/service";

/**
 * How long a directory stays known to have records. A directory practically never loses all its records,
 * so this only bounds how long a page keeps offering charts after a full purge.
 */
const HAS_RECORDS_TTL_MS = 5 * 60 * 1000;

/** `null` when the Hub could not answer. */
const directoryHasRecords = async (directoryId: string): Promise<boolean | null> => {
  const cacheKey = createCacheKey.hub.hasFeedbackRecords(directoryId);

  // A cache that is down or misses falls through to the Hub; only a positive answer is ever stored.
  const cached = await cache.get<boolean>(cacheKey);
  if (cached.ok && cached.data === true) {
    return true;
  }

  const result = await listFeedbackRecords({ tenant_id: directoryId, limit: 1 }, { failFast: true });
  if (result.error) {
    return null;
  }

  const hasRecords = (result.data?.data?.length ?? 0) > 0;
  if (hasRecords) {
    await cache.set(cacheKey, true, HAS_RECORDS_TTL_MS);
  }

  return hasRecords;
};

export const hasFeedbackRecordsInDirectories = async (directoryIds: string[]): Promise<boolean> => {
  if (directoryIds.length === 0) {
    return false;
  }

  const results = await Promise.all(directoryIds.map(directoryHasRecords));

  if (results.includes(true)) {
    return true;
  }

  // Do not lock creation flows when record availability is unknown.
  return results.includes(null);
};

export const hasWorkspaceFeedbackRecords = async (workspaceId: string): Promise<boolean> => {
  const directories = await getFeedbackDirectoriesByWorkspaceId(workspaceId);

  return hasFeedbackRecordsInDirectories(directories.map((directory) => directory.id));
};
