import "server-only";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { getWorkspaceStateCacheKeys } from "@/lib/cache/workspace-state-keys";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * Clear the cached SDK payloads of deleted workspaces (ENG-3703). The client routes serve a cached
 * payload without looking the workspace up (`readClientPayload`), so without this a deleted workspace
 * would keep being served until its entry expired. Best-effort: a failed clear only delays the 404 by
 * the entry's 60 s TTL, which the CDN's own cache of the response already allows.
 */
export const invalidateWorkspaceStates = async (workspaceIds: string[]): Promise<void> => {
  if (workspaceIds.length === 0) return;
  try {
    const result = await cache.del(workspaceIds.flatMap(getWorkspaceStateCacheKeys));
    if (!result.ok) {
      logger.warn({ workspaceIds }, "Could not clear the cached state of deleted workspaces");
    }
  } catch (error) {
    logger.warn(
      { ...loggableError(error), workspaceIds },
      "Could not clear the cached state of deleted workspaces"
    );
  }
};
