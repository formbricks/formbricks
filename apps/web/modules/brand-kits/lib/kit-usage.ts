import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import {
  BRAND_KIT_IN_USE_SURVEYS_LIMIT,
  type TBrandKitAvailability,
  type TBrandKitAvailabilityInput,
  type TBrandKitWorkspaceRow,
} from "../types";
import {
  BrandKitAvailabilityInUseError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
  DefaultBrandKitOwnerChangedError,
  type TBrandKitUsage,
} from "./kit-errors";
import { countBrandKitWorkflowsByWorkspace, moveWorkflowSteps, readWorkflowUsage } from "./workflow-usage";

/**
 * Where kits are available and what uses them (ENG-7662, ENG-7666): the usage a delete or a narrowing is
 * refused with, the availability write, the Settings tab's workspace rows, the Organization default kit
 * and a new workspace's fresh kit. Kit CRUD itself is `kits.ts`, which re-exports these.
 */

/**
 * How many surveys of `workspaceIds` use each kit, for a reader who reaches only those workspaces (an MCP
 * grant limited to selected workspaces, ENG-7674). A kit no such survey uses is absent.
 */
export const countBrandKitSurveysInWorkspaces = async (
  brandKitIds: ReadonlyArray<string>,
  workspaceIds: ReadonlyArray<string>
): Promise<ReadonlyMap<string, number>> => {
  if (brandKitIds.length === 0 || workspaceIds.length === 0) return new Map();
  const rows = await prisma.survey.groupBy({
    by: ["brandKitId"],
    where: { brandKitId: { in: [...brandKitIds] }, workspaceId: { in: [...workspaceIds] } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.brandKitId, row._count._all]));
};

/**
 * What uses the kit, in every workspace or only in `workspaceIds`: its surveys, its workflows (ADR 0097:
 * a draft or live version on it, archived ones not), its Pop-ups (ADR 0109, archived ones too) and the
 * Workspace default kits.
 */
export const readUsage = async (
  tx: Prisma.TransactionClient,
  {
    organizationId,
    brandKitId,
    isOrganizationDefault,
    workspaceIds,
  }: { organizationId: string; brandKitId: string; isOrganizationDefault: boolean; workspaceIds?: string[] }
): Promise<TBrandKitUsage> => {
  const inWorkspaces = workspaceIds ? { workspaceId: { in: workspaceIds } } : {};
  const popupWhere = { brandKitId, type: "popup" as const, ...inWorkspaces };
  const [surveys, surveyCount, workflowUsage, workspaces, popups, popupCount] = await Promise.all([
    tx.survey.findMany({
      where: { brandKitId, ...inWorkspaces },
      select: { id: true, name: true, workspace: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: BRAND_KIT_IN_USE_SURVEYS_LIMIT,
    }),
    tx.survey.count({ where: { brandKitId, ...inWorkspaces } }),
    readWorkflowUsage(tx, { organizationId, brandKitId, workspaceIds }),
    tx.workspace.findMany({
      where: { defaultBrandKitId: brandKitId, ...(workspaceIds ? { id: { in: workspaceIds } } : {}) },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    tx.creative.findMany({
      where: popupWhere,
      select: { id: true, name: true, workspace: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: BRAND_KIT_IN_USE_SURVEYS_LIMIT,
    }),
    tx.creative.count({ where: popupWhere }),
  ]);
  return {
    surveys: surveys.map(({ id, name, workspace }) => ({
      id,
      name,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    })),
    surveyCount,
    ...workflowUsage,
    popups: popups.map(({ id, name, workspace }) => ({
      id,
      name,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    })),
    popupCount,
    workspaces,
    isOrganizationDefault,
  };
};

/** Whether a usage read finds anything that refuses a delete without replacement, or a narrowing. */
export const isBrandKitUsed = (usage: TBrandKitUsage): boolean =>
  usage.isOrganizationDefault ||
  usage.surveyCount > 0 ||
  usage.workflowCount > 0 ||
  usage.popupCount > 0 ||
  usage.workspaces.length > 0;

/**
 * Write the kit's availability inside the save's transaction, the kit row locked. Selected workspaces must
 * be the organization's. The workspaces the kit leaves (every other workspace when it was available in all)
 * must not use it: their surveys, workflows and Workspace default kits are listed in the refusal. Steps
 * there that don't count as use, of archived workflows and of versions that aren't live, move to their
 * workspace's default kit in the same transaction (ADR 0097), so a restored workflow never names a kit it
 * can't use. The Organization
 * default kit may be narrowed too: setting it never widened it, and new workspaces are added on creation.
 * A survey, workflow or Workspace default write that picks the kit takes a share lock on the kit row and re-reads
 * its availability inside its own transaction (`lockBrandKitForUse`), so it serializes with this one: it
 * either lands first and is listed here, or waits and is refused.
 */
export const writeAvailability = async (
  tx: Prisma.TransactionClient,
  {
    organizationId,
    brandKitId,
    current,
    next,
  }: {
    organizationId: string;
    brandKitId: string;
    current: TBrandKitAvailability;
    next: TBrandKitAvailabilityInput;
  }
): Promise<void> => {
  if (next.type === "all") {
    await tx.brandKitWorkspace.deleteMany({ where: { brandKitId } });
    return;
  }
  const selected = [...new Set(next.workspaceIds)];
  const found = await tx.workspace.count({ where: { id: { in: selected }, organizationId } });
  if (found !== selected.length) throw new BrandKitWorkspaceNotFoundError();

  const leaving =
    current === "all"
      ? (
          await tx.workspace.findMany({
            where: { organizationId, id: { notIn: selected } },
            select: { id: true },
          })
        ).map(({ id }) => id)
      : (
          await tx.brandKitWorkspace.findMany({
            where: { brandKitId, workspaceId: { notIn: selected } },
            select: { workspaceId: true },
          })
        ).map(({ workspaceId }) => workspaceId);
  if (leaving.length > 0) {
    const usage = await readUsage(tx, {
      organizationId,
      brandKitId,
      isOrganizationDefault: false,
      workspaceIds: leaving,
    });
    if (isBrandKitUsed(usage)) throw new BrandKitAvailabilityInUseError(usage);
    await moveWorkflowSteps(tx, { organizationId, brandKitId, toBrandKitId: null, workspaceIds: leaving });
  }

  await tx.brandKitWorkspace.deleteMany({ where: { brandKitId, workspaceId: { notIn: selected } } });
  await tx.brandKitWorkspace.createMany({
    data: selected.map((workspaceId) => ({ brandKitId, workspaceId })),
    skipDuplicates: true,
  });
};

/**
 * Every workspace of the organization, by name, as the kit editor's Settings tab lists them: whether the
 * kit is available there, the workspace's Workspace default kit and how many of its surveys and workflows
 * use this kit.
 * Throws `BrandKitNotFoundError` for a kit the organization doesn't have.
 */
export const getBrandKitWorkspaces = async (
  organizationId: string,
  brandKitId: string
): Promise<TBrandKitWorkspaceRow[]> => {
  const kit = await prisma.brandKit.findFirst({
    where: { id: brandKitId, organizationId },
    select: { availability: true, workspaces: { select: { workspaceId: true } } },
  });
  if (!kit) throw new BrandKitNotFoundError();

  const [workspaces, counts, workflowCounts, popupCounts] = await Promise.all([
    prisma.workspace.findMany({
      where: { organizationId },
      select: { id: true, name: true, defaultBrandKit: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    prisma.survey.groupBy({ by: ["workspaceId"], where: { brandKitId }, _count: { _all: true } }),
    countBrandKitWorkflowsByWorkspace(prisma, organizationId, brandKitId),
    prisma.creative.groupBy({ by: ["workspaceId"], where: { brandKitId }, _count: { _all: true } }),
  ]);
  const popupCountByWorkspace = new Map(popupCounts.map((row) => [row.workspaceId, row._count._all]));
  const selected = new Set(kit.workspaces.map(({ workspaceId }) => workspaceId));
  const countByWorkspace = new Map(counts.map((row) => [row.workspaceId, row._count._all]));
  return workspaces.map(({ id, name, defaultBrandKit }) => ({
    id,
    name,
    isAvailable: kit.availability === "all" || selected.has(id),
    defaultBrandKit,
    surveyCount: countByWorkspace.get(id) ?? 0,
    workflowCount: workflowCounts.get(id) ?? 0,
    popupCount: popupCountByWorkspace.get(id) ?? 0,
  }));
};

/**
 * Make the kit the Organization default kit (ENG-7666): workspaces created from now on start with it and
 * are added to it. It changes neither the kit's availability nor any existing workspace. The organization
 * row is locked as the new-workspace trigger locks it, so a workspace created meanwhile gets one default or
 * the other. Returns the kit it replaced. Throws `BrandKitNotFoundError` for a kit the organization doesn't
 * have. With `expectedUpdatedAt` (the organization's `updatedAt` from the caller's read), an organization
 * changed since throws `DefaultBrandKitOwnerChangedError` and nothing is written; the row lock makes the
 * comparison hold until the write.
 */
export const setOrganizationDefaultBrandKit = (
  organizationId: string,
  brandKitId: string,
  expectedUpdatedAt?: Date
): Promise<{ previousBrandKitId: string | null }> =>
  prisma.$transaction(async (tx) => {
    const [organization] = await tx.$queryRaw<{ defaultBrandKitId: string | null; updatedAt: Date }[]>`
      SELECT "defaultBrandKitId", "updated_at" AS "updatedAt" FROM "Organization"
      WHERE "id" = ${organizationId} FOR NO KEY UPDATE
    `;
    if (!organization) throw new BrandKitNotFoundError();
    if (expectedUpdatedAt && organization.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new DefaultBrandKitOwnerChangedError("organization", expectedUpdatedAt, organization.updatedAt);
    }
    const kit = await tx.brandKit.findFirst({
      where: { id: brandKitId, organizationId },
      select: { id: true },
    });
    if (!kit) throw new BrandKitNotFoundError();
    await tx.organization.update({
      where: { id: organizationId },
      data: { defaultBrandKitId: brandKitId },
      select: { id: true },
    });
    return { previousBrandKitId: organization.defaultBrandKitId };
  });

/**
 * The workspace the kit editor previews in and validates CSS against: a workspace whose default the kit
 * is, else the organization's oldest workspace; owners and managers may write to every workspace of their
 * organization. `null` for an organization without workspaces. The kit's images (logo, favicon, link
 * preview image, background) are filed under the kit instead (`kit-storage.ts`).
 */
export const getBrandKitPreviewWorkspaceId = async (
  organizationId: string,
  brandKitId: string
): Promise<string | null> => {
  const workspace =
    (await prisma.workspace.findFirst({
      where: { organizationId, defaultBrandKitId: brandKitId },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })) ??
    (await prisma.workspace.findFirst({
      where: { organizationId },
      select: { id: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }));
  return workspace?.id ?? null;
};
