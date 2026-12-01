import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import type { TCustomCssInput, TCustomCssStored, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { cache } from "@/lib/cache";
import { isUniqueConstraintError } from "@/lib/utils/prisma-error";
import {
  isSameStoredCustomCss,
  parseStoredCustomCss,
  resolveCustomCssWriteOrThrow,
} from "@/modules/custom-css/lib/service";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import {
  BRAND_KIT_IN_USE_SURVEYS_LIMIT,
  type TBrandKit,
  type TBrandKitLogoPlacement,
  type TBrandKitSummary,
} from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import {
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
  type TBrandKitUsage,
} from "./kit-errors";
import { needsRemoveBrandingForImages } from "./kit-images";

/**
 * Kit CRUD for Organization settings › Brand kits (ENG-7662). Authorization is the caller's: owners and
 * managers (`brandKit.manage`, see `authorization.ts`). Every function is scoped by the organization, so a
 * kit of another organization is not found.
 */

/** A fresh kit: Formbricks' default theme, unlocked (decision ENG-7132), the page font on, like the trigger's. */
const NEW_KIT_STYLING: TWorkspaceStyling = { allowStyleOverwrite: true, pageFont: true };

const summarySelect = {
  id: true,
  name: true,
  styling: true,
  logo: true,
  faviconUrl: true,
  availability: true,
  defaultForOrganization: { select: { id: true } },
  defaultForWorkspaces: { select: { id: true, name: true }, orderBy: { name: "asc" } },
  _count: { select: { surveys: true } },
} as const;

// The database package does not re-export BrandKit select types, so the row types come from the queries.
const _findSummaryRow = (id: string) =>
  prisma.brandKit.findUniqueOrThrow({ where: { id }, select: summarySelect });
type TSummaryRow = Awaited<ReturnType<typeof _findSummaryRow>>;

const toSummary = (row: TSummaryRow): TBrandKitSummary => ({
  id: row.id,
  name: row.name,
  styling: row.styling,
  logo: row.logo ?? null,
  faviconUrl: row.faviconUrl,
  availability: row.availability,
  isOrganizationDefault: row.defaultForOrganization !== null,
  defaultForWorkspaces: row.defaultForWorkspaces,
  surveyCount: row._count.surveys,
});

const detailSelect = {
  ...summarySelect,
  customCss: true,
  linkPreviewImageUrl: true,
  logoPlacement: true,
  updatedAt: true,
} as const;

const _findDetailRow = (id: string) =>
  prisma.brandKit.findUniqueOrThrow({ where: { id }, select: detailSelect });
type TDetailRow = Awaited<ReturnType<typeof _findDetailRow>>;

const toDetail = (row: TDetailRow): TBrandKit => ({
  ...toSummary(row),
  customCss: toCustomCssSource(parseStoredCustomCss(row.customCss)),
  linkPreviewImageUrl: row.linkPreviewImageUrl,
  logoPlacement: row.logoPlacement,
  updatedAt: row.updatedAt.toISOString(),
});

/** The organization's kits by name, with where each is the default and how many surveys use it. */
export const listBrandKits = async (organizationId: string): Promise<TBrandKitSummary[]> => {
  const rows = await prisma.brandKit.findMany({
    where: { organizationId },
    select: summarySelect,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return rows.map(toSummary);
};

/** One kit of the organization, as the editor edits it; `null` when the organization has no such kit. */
export const getBrandKit = async (organizationId: string, brandKitId: string): Promise<TBrandKit | null> => {
  const row = await prisma.brandKit.findFirst({
    where: { id: brandKitId, organizationId },
    select: detailSelect,
  });
  return row ? toDetail(row) : null;
};

/** The kit's organization, for routes addressed by kit id; `null` for an unknown kit. */
export const getBrandKitOrganizationId = async (brandKitId: string): Promise<string | null> =>
  (await prisma.brandKit.findUnique({ where: { id: brandKitId }, select: { organizationId: true } }))
    ?.organizationId ?? null;

const toName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) throw new BrandKitNameRequiredError();
  return trimmed;
};

/**
 * Create a kit, available in all workspaces (decision ENG-7128) with Formbricks' default theme and the
 * organization's whitelabel favicon, as a workspace's fresh kit gets. Every plan has one kit: when the
 * organization already has one, another needs `isMultipleKitsAllowed` (`getMultipleBrandKitsPermission`).
 * The organization row is locked so two creates can't both be the first kit.
 */
export const createBrandKit = async ({
  organizationId,
  name,
  isMultipleKitsAllowed,
}: {
  organizationId: string;
  name: string;
  isMultipleKitsAllowed: boolean;
}): Promise<{ id: string }> => {
  const kitName = toName(name);
  let created: { id: string };
  try {
    created = await prisma.$transaction(async (tx) => {
      const [organization] = await tx.$queryRaw<{ whitelabel: { faviconUrl?: string | null } | null }[]>`
        SELECT "whitelabel" FROM "Organization" WHERE "id" = ${organizationId} FOR NO KEY UPDATE
      `;
      if (!organization) throw new BrandKitNotFoundError();
      if (!isMultipleKitsAllowed && (await tx.brandKit.count({ where: { organizationId } })) > 0) {
        throw new BrandKitsPlanRequiredError();
      }
      return tx.brandKit.create({
        data: {
          organizationId,
          name: kitName,
          styling: NEW_KIT_STYLING,
          faviconUrl: organization.whitelabel?.faviconUrl ?? null,
          availability: "all",
        },
        select: { id: true },
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new BrandKitNameTakenError();
    throw error;
  }
  await projectBrandKitsAfterCommit([created.id]);
  return created;
};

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

export type TBrandKitUpdate = {
  organizationId: string;
  brandKitId: string;
  name?: string;
  styling?: TWorkspaceStyling;
  logo?: TLogo | null;
  /** The kit CSS source; `null` removes it. Processed and plan-checked like workspace CSS (ENG-2949). */
  customCss?: TCustomCssInput | null;
  /** Where link surveys show the kit's logo (ENG-7668). */
  logoPlacement?: TBrandKitLogoPlacement;
  /** Who the CSS processing is charged to (the custom CSS budget). */
  principal?: string | null;
  /** The kit's favicon (ENG-7667); `null` removes it. */
  faviconUrl?: string | null;
  /** The kit's link preview image (ENG-7667); `null` removes it. */
  linkPreviewImageUrl?: string | null;
  /** `getRemoveBrandingPermission`: a new favicon or link preview image needs it. */
  isRemoveBrandingAllowed?: boolean;
};

export type TBrandKitUpdateResult = {
  kit: TBrandKit;
  previous: Pick<
    TBrandKit,
    "name" | "styling" | "logo" | "customCss" | "logoPlacement" | "faviconUrl" | "linkPreviewImageUrl"
  >;
  customCssWarnings: TCustomCssWarning[];
};

const toJsonColumn = (value: TCustomCssStored | null) => value ?? Prisma.DbNull;

/**
 * Save a kit from the editor. It applies to every survey using the kit at once; the cached environment
 * state of every workspace the kit reaches is dropped after the commit. CSS is resolved against the stored
 * revision outside the row lock (the processor is CPU-bound) and re-resolved under it only when another
 * save changed it in between; a real change keeps the replaced CSS as `customCssPrevious`. Throws
 * `CustomCssPlanRequiredError` / `CustomCssInvalidError` for CSS it can't store, and
 * `BrandKitImagesPlanRequiredError` for a new favicon or link preview image without remove-branding.
 */
export const updateBrandKit = async ({
  organizationId,
  brandKitId,
  name,
  styling,
  logo,
  customCss,
  logoPlacement,
  principal,
  faviconUrl,
  linkPreviewImageUrl,
  isRemoveBrandingAllowed = false,
}: TBrandKitUpdate): Promise<TBrandKitUpdateResult> => {
  const before = await prisma.brandKit.findFirst({
    where: { id: brandKitId, organizationId },
    select: detailSelect,
  });
  if (!before) throw new BrandKitNotFoundError();
  if (!isRemoveBrandingAllowed && needsRemoveBrandingForImages(before, { faviconUrl, linkPreviewImageUrl })) {
    throw new BrandKitImagesPlanRequiredError();
  }
  const storedBefore = parseStoredCustomCss(before.customCss);
  const resolveCss = (existing: TCustomCssStored | null, charged?: string | null) =>
    resolveCustomCssWriteOrThrow({
      scope: "workspace",
      organizationId,
      existing,
      input: customCss ?? null,
      principal: charged,
    });
  const resolved = customCss === undefined ? null : await resolveCss(storedBefore, principal);

  let row: TDetailRow;
  let warnings: TCustomCssWarning[] = resolved?.warnings ?? [];
  try {
    row = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ customCss: unknown }[]>`
        SELECT "customCss" FROM "BrandKit"
        WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (!locked) throw new BrandKitNotFoundError();

      let css = resolved;
      const current = parseStoredCustomCss(locked.customCss);
      if (css && !isSameStoredCustomCss(current, storedBefore)) {
        css = await resolveCss(current);
        warnings = css.warnings;
      }
      return tx.brandKit.update({
        where: { id: brandKitId },
        data: {
          ...(name === undefined ? {} : { name: toName(name) }),
          ...(styling === undefined ? {} : { styling }),
          ...(logo === undefined ? {} : { logo: logo ?? Prisma.DbNull }),
          ...(logoPlacement === undefined ? {} : { logoPlacement }),
          ...(faviconUrl === undefined ? {} : { faviconUrl }),
          ...(linkPreviewImageUrl === undefined ? {} : { linkPreviewImageUrl }),
          ...(css?.changed
            ? { customCss: toJsonColumn(css.stored), ...(current ? { customCssPrevious: current } : {}) }
            : {}),
        },
        select: detailSelect,
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new BrandKitNameTakenError();
    throw error;
  }

  await invalidateBrandKitCaches(brandKitId);
  const previous = toDetail(before);
  return {
    kit: toDetail(row),
    previous: {
      name: previous.name,
      styling: previous.styling,
      logo: previous.logo,
      customCss: previous.customCss,
      logoPlacement: previous.logoPlacement,
      faviconUrl: previous.faviconUrl,
      linkPreviewImageUrl: previous.linkPreviewImageUrl,
    },
    customCssWarnings: warnings,
  };
};

const readUsage = async (
  tx: Prisma.TransactionClient,
  brandKitId: string,
  isOrganizationDefault: boolean
): Promise<TBrandKitUsage> => {
  const [surveys, surveyCount, workspaces] = await Promise.all([
    tx.survey.findMany({
      where: { brandKitId },
      select: { id: true, name: true, workspace: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: BRAND_KIT_IN_USE_SURVEYS_LIMIT,
    }),
    tx.survey.count({ where: { brandKitId } }),
    tx.workspace.findMany({
      where: { defaultBrandKitId: brandKitId },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  return {
    surveys: surveys.map(({ id, name, workspace }) => ({
      id,
      name,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    })),
    surveyCount,
    workspaces,
    isOrganizationDefault,
  };
};

/**
 * Delete a kit nothing uses. A kit used by a survey or as a Workspace default kit, or the Organization
 * default kit, throws `BrandKitInUseError` with what uses it. The kit row is locked; the NO ACTION foreign
 * keys refuse a use that lands after the check, which answers the same error.
 */
export const deleteBrandKit = async (organizationId: string, brandKitId: string): Promise<void> => {
  try {
    await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "BrandKit"
        WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (!locked) throw new BrandKitNotFoundError();
      const isOrganizationDefault =
        (await tx.organization.count({ where: { id: organizationId, defaultBrandKitId: brandKitId } })) > 0;
      const usage = await readUsage(tx, brandKitId, isOrganizationDefault);
      if (usage.isOrganizationDefault || usage.surveyCount > 0 || usage.workspaces.length > 0) {
        throw new BrandKitInUseError(usage);
      }
      await tx.brandKit.delete({ where: { id: brandKitId } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      const usage = await readUsage(
        prisma,
        brandKitId,
        (await prisma.organization.count({ where: { id: organizationId, defaultBrandKitId: brandKitId } })) >
          0
      );
      throw new BrandKitInUseError(usage);
    }
    throw error;
  }
};

/**
 * Where the kit editor uploads the kit's images (logo, background; ENG-7667's favicon and link preview
 * image): public storage is keyed by workspace, and a kit belongs to the organization. A workspace whose
 * default the kit is, else the organization's oldest workspace; owners and managers may write to every
 * workspace of their organization. `null` for an organization without workspaces.
 */
export const getBrandKitUploadWorkspaceId = async (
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
