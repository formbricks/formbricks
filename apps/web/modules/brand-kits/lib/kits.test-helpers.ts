import { prisma } from "@formbricks/database";
import { brandKitWorkspaceIdBatches, getBrandKit } from "./kits";

/** Reads shared by the brand kit integration suites. */

export const kitOf = async (workspaceId: string) =>
  (
    await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    })
  ).defaultBrandKitId;

/** The kit by id, whichever organization it is in: for assertions on rows a refusal must leave alone. */
export const getBrand = async (brandKitId: string) => {
  const { organizationId } = await prisma.brandKit.findUniqueOrThrow({
    where: { id: brandKitId },
    select: { organizationId: true },
  });
  return (await getBrandKit(organizationId, brandKitId))!;
};

export const createSurvey = (workspaceId: string, name: string, brandKitId?: string) =>
  prisma.survey.create({
    data: { name, workspaceId, ...(brandKitId ? { brandKitId } : {}) },
    select: { id: true },
  });

export const workspaceIdsOf = async (brandKitId: string): Promise<string[]> => {
  const ids: string[] = [];
  for await (const batch of brandKitWorkspaceIdBatches(brandKitId)) ids.push(...batch);
  return ids;
};
