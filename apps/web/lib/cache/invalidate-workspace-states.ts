import "server-only";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { getWorkspaceStateCacheKeys } from "@/lib/cache/workspace-state-keys";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * Drop the cached SDK payloads (environment state and Targeting list) of `workspaceIds` after `change`,
 * so the client routes stop serving what it replaced. Best-effort: a failed clear is logged with
 * `context` (by default the workspace ids) and only delays the change by the entries' 60 s TTL, which
 * the CDN's own cache of the responses already allows.
 *
 * A workspace deletion must clear them too (ENG-3703): the client routes serve a cached payload without
 * looking the workspace up (`readClientPayload`). A request that resolved the workspace just before the
 * deletion committed can still write its entry after this clear; that entry, too, lives at most the TTL.
 */
export const invalidateWorkspaceStates = async (
  workspaceIds: string[],
  change: string,
  context?: Record<string, unknown>
): Promise<void> => {
  if (workspaceIds.length === 0) return;
  const logContext = context ?? { workspaceIds };
  const message = `Could not invalidate the workspace state after a ${change}`;
  try {
    const result = await cache.del(workspaceIds.flatMap(getWorkspaceStateCacheKeys));
    if (!result.ok) logger.warn(logContext, message);
  } catch (error) {
    logger.warn({ err: loggableError(error), ...logContext }, message);
  }
};
