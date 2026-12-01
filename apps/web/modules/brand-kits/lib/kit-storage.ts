import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { deleteFilesByPrefix } from "@formbricks/storage";

/**
 * A brand kit's images (logo, favicon, link preview image) are filed under the kit, `{brandKitId}/public/…`
 * (Decision 4: "their images go with the kit"), not under a workspace: deleting a workspace leaves them,
 * deleting the kit removes them. Kits upgraded from a workspace keep their logo where it was uploaded,
 * under that workspace.
 */

/** Whether a storage id names a brand kit, so the storage route serves its public images. */
export const isBrandKitStorageId = async (storageId: string): Promise<boolean> =>
  (await prisma.brandKit.count({ where: { id: storageId } })) > 0;

/**
 * Remove a deleted kit's images. Best-effort and after the delete committed: nothing points at them any
 * more, so a storage failure leaves orphaned objects and is logged, never thrown.
 */
export const deleteBrandKitFilesBestEffort = async (brandKitId: string): Promise<void> => {
  try {
    const result = await deleteFilesByPrefix(`${brandKitId}/`);
    if (!result.ok)
      logger.error({ error: result.error, brandKitId }, "Could not delete a brand kit's images");
  } catch (error) {
    logger.error({ error, brandKitId }, "Could not delete a brand kit's images");
  }
};
