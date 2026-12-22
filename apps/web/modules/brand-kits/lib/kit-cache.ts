import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { invalidateWorkspaceStates } from "@/lib/cache/invalidate-workspace-states";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * Which cached environment states a kit change reaches (ENG-7662). A leaf module, so the custom CSS service
 * — which `kits.ts` itself imports — can refresh every workspace of a shared Workspace default kit too.
 */

/** Workspaces read, and their cached states dropped, per round: the work per round stays bounded. */
export const BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE = 500;

/**
 * The workspaces a change to the kit reaches, in batches of at most `BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE`:
 * every workspace of the organization while the kit is available in all of them (paged by id), else the
 * workspaces it is available in, whose default it is, or whose surveys or Pop-ups use it (a narrowing is refused
 * while a workspace outside the selection uses the kit, so these stay within the at most 500 selected).
 */
export async function* brandKitWorkspaceIdBatches(brandKitId: string): AsyncGenerator<string[]> {
  const kit = await prisma.brandKit.findUnique({
    where: { id: brandKitId },
    select: { organizationId: true, availability: true },
  });
  if (!kit) return;
  if (kit.availability === "all") {
    let cursor: string | undefined;
    for (;;) {
      const workspaces = await prisma.workspace.findMany({
        where: { organizationId: kit.organizationId },
        select: { id: true },
        orderBy: { id: "asc" },
        take: BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (workspaces.length > 0) yield workspaces.map(({ id }) => id);
      if (workspaces.length < BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE) return;
      cursor = workspaces.at(-1)?.id;
    }
  }
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "workspaceId" AS "id" FROM "BrandKitWorkspace" WHERE "brandKitId" = ${brandKitId}
    UNION SELECT "id" FROM "Workspace" WHERE "defaultBrandKitId" = ${brandKitId}
    UNION SELECT DISTINCT "workspaceId" FROM "Survey" WHERE "brandKitId" = ${brandKitId}
    UNION SELECT DISTINCT "workspaceId" FROM "Creative" WHERE "brandKitId" = ${brandKitId}
  `;
  for (let start = 0; start < rows.length; start += BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE) {
    yield rows.slice(start, start + BRAND_KIT_CACHE_INVALIDATION_BATCH_SIZE).map(({ id }) => id);
  }
}

/**
 * Drop the cached environment state and Targeting list of every workspace the kit reaches, a batch at a
 * time, so app surveys show a saved change without waiting for the 60-second cache. Link surveys render
 * per request and need nothing. Best-effort: a failure only delays the change by the cache's TTL.
 */
export const invalidateBrandKitCaches = async (brandKitId: string): Promise<void> => {
  try {
    for await (const workspaceIds of brandKitWorkspaceIdBatches(brandKitId)) {
      await invalidateWorkspaceStates(workspaceIds, "brand kit change", { brandKitId });
    }
  } catch (error) {
    // The batches' database reads; `invalidateWorkspaceStates` never throws.
    logger.warn(
      { err: loggableError(error), brandKitId },
      "Could not invalidate the workspace state after a brand kit change"
    );
  }
};
