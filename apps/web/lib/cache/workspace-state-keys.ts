import { createCacheKey } from "@formbricks/cache";

/**
 * The cached SDK payloads built from one workspace: the environment state and the Targeting list
 * (ADR 0101). Whatever clears one clears both, so a change never shows in one and not the other.
 */
export const getWorkspaceStateCacheKeys = (workspaceId: string) => [
  createCacheKey.workspace.state(workspaceId),
  createCacheKey.workspace.targeting(workspaceId),
];
