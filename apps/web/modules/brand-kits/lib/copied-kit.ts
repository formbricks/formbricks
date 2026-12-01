import "server-only";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TAuthorizationActor } from "@/lib/authorization";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";

/** Why a copied survey has another kit than its source: the source's kit can't be used in the target. */
export type TSurveyCopyBrandKitNotice = Readonly<{
  kitName: string;
  workspaceName: string;
  fallbackKitName: string;
}>;

export type TCopiedBrandKit = Readonly<{ brandKitId: string; notice?: TSurveyCopyBrandKitNotice }>;

/**
 * The kit a survey copied into `targetWorkspaceId` gets (ADR-0065): the source's kit when the copier may
 * use it there, otherwise the target's Workspace default kit, with a notice saying so. A copy never fails
 * for lack of a usable kit; a failed availability check (SpiceDB unreachable) still fails it.
 */
export const resolveCopiedBrandKit = async ({
  actor,
  sourceKit,
  targetWorkspaceId,
}: {
  actor: TAuthorizationActor;
  sourceKit: Readonly<{ id: string; name: string }>;
  targetWorkspaceId: string;
}): Promise<TCopiedBrandKit> => {
  try {
    await assertCanUseBrandKit({ actor, brandKitId: sourceKit.id, workspaceId: targetWorkspaceId });
    return { brandKitId: sourceKit.id };
  } catch (error) {
    if (!(error instanceof AuthorizationError) && !(error instanceof ResourceNotFoundError)) throw error;
  }

  const target = await prisma.workspace.findUnique({
    where: { id: targetWorkspaceId },
    select: { name: true, defaultBrandKit: { select: { id: true, name: true } } },
  });
  if (!target) throw new ResourceNotFoundError("Workspace", targetWorkspaceId);

  const fallbackKit = target.defaultBrandKit;
  if (fallbackKit.id === sourceKit.id) return { brandKitId: fallbackKit.id };
  return {
    brandKitId: fallbackKit.id,
    notice: { kitName: sourceKit.name, workspaceName: target.name, fallbackKitName: fallbackKit.name },
  };
};
