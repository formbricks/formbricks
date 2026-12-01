import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";

/**
 * Which cached environment states a kit change reaches (ENG-7662). A leaf module, so the custom CSS service
 * — which `kits.ts` itself imports — can refresh every workspace of a shared Workspace default kit too.
 */

/**
 * The workspaces a change to the kit reaches: every workspace of the organization while the kit is
 * available in all of them, else the workspaces it is available in, whose default it is, or whose surveys
 * use it.
 */
export const getBrandKitWorkspaceIds = async (brandKitId: string): Promise<string[]> => {
  const kit = await prisma.brandKit.findUnique({
    where: { id: brandKitId },
    select: { organizationId: true, availability: true },
  });
  if (!kit) return [];
  if (kit.availability === "all") {
    const workspaces = await prisma.workspace.findMany({
      where: { organizationId: kit.organizationId },
      select: { id: true },
    });
    return workspaces.map(({ id }) => id);
  }
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "workspaceId" AS "id" FROM "BrandKitWorkspace" WHERE "brandKitId" = ${brandKitId}
    UNION SELECT "id" FROM "Workspace" WHERE "defaultBrandKitId" = ${brandKitId}
    UNION SELECT DISTINCT "workspaceId" FROM "Survey" WHERE "brandKitId" = ${brandKitId}
  `;
  return rows.map(({ id }) => id);
};

/**
 * Drop the cached environment state of every workspace the kit reaches, so app surveys show a saved
 * change without waiting for the 60-second cache. Link surveys render per request and need nothing.
 * Best-effort: a failure only delays the change by the cache's TTL.
 */
export const invalidateBrandKitCaches = async (brandKitId: string): Promise<void> => {
  try {
    const workspaceIds = await getBrandKitWorkspaceIds(brandKitId);
    if (workspaceIds.length === 0) return;
    const result = await cache.del(workspaceIds.map((id) => createCacheKey.workspace.state(id)));
    if (!result.ok) {
      logger.warn({ brandKitId }, "Could not invalidate the workspace states after a brand kit change");
    }
  } catch (error) {
    logger.warn({ error, brandKitId }, "Could not invalidate the workspace states after a brand kit change");
  }
};
