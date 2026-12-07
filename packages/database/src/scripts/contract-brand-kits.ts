import type { PrismaClient } from "../prisma";

type TBrandKitClient = Pick<PrismaClient, "brandKit" | "workspace">;

/** The workspace's Workspace default kit: its look and CSS are the workspace's (ADR-0067). */
export const getWorkspaceDefaultBrandKitId = async (
  prisma: TBrandKitClient,
  workspaceId: string
): Promise<string> =>
  (
    await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    })
  ).defaultBrandKitId;

/**
 * Brand kits (ENG-7670): one disposable kit each for `PATCH` and `DELETE /api/v3/brand-kits/{brandKitId}`,
 * neither used by a survey or as a default, so a key that may manage kits gets their 200 and 204. Kept as
 * they are on a rerun. Answers the workspace's default kit, the read kit: setting it as the workspace's
 * default, or as a survey's kit, is a no-op that answers 200. Kits reach SpiceDB through the outbox
 * triggers, which the job drains.
 */
export async function seedContractBrandKits(
  prisma: TBrandKitClient,
  {
    organizationId,
    workspaceId,
    kits,
  }: { organizationId: string; workspaceId: string; kits: ReadonlyArray<{ id: string; name: string }> }
): Promise<string> {
  for (const { id, name } of kits) {
    await prisma.brandKit.upsert({
      where: { id },
      update: {},
      create: { id, name, organizationId, styling: { allowStyleOverwrite: true } },
    });
  }
  return getWorkspaceDefaultBrandKitId(prisma, workspaceId);
}
