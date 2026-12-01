import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TCustomCssInput, TCustomCssStored, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { isUniqueConstraintError } from "@/lib/utils/prisma-error";
import {
  isSameStoredCustomCss,
  parseStoredCustomCss,
  resolveCustomCssWriteOrThrow,
} from "@/modules/custom-css/lib/service";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import {
  BRAND_KIT_IN_USE_SURVEYS_LIMIT,
  BRAND_KIT_ORGANIZATION_LIMIT,
  type TBrandKit,
  type TBrandKitAvailability,
  type TBrandKitAvailabilityInput,
  type TBrandKitLogoPlacement,
  type TBrandKitSummary,
  type TBrandKitWorkspaceRow,
} from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import { invalidateBrandKitCaches } from "./kit-cache";
import { deleteBrandKitFilesBestEffort } from "./kit-storage";
import {
  BrandKitAvailabilityInUseError,
  BrandKitChangedError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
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
  workspaces: { select: { workspaceId: true }, orderBy: { workspaceId: "asc" } },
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
  availableWorkspaceIds:
    row.availability === "workspaces" ? row.workspaces.map(({ workspaceId }) => workspaceId) : [],
  customCss: toCustomCssSource(parseStoredCustomCss(row.customCss)),
  linkPreviewImageUrl: row.linkPreviewImageUrl,
  logoPlacement: row.logoPlacement,
  updatedAt: row.updatedAt.toISOString(),
});

/** One page of the organization's kits by name (names are unique in an organization): after `afterName`. */
export type TBrandKitPage = { limit: number; afterName?: string };

/** The shared query of both lists; `take` is one past the page so the caller knows whether more follow. */
const kitListArgs = (organizationId: string, page?: TBrandKitPage) => ({
  where: { organizationId, ...(page?.afterName === undefined ? {} : { name: { gt: page.afterName } }) },
  orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
  ...(page ? { take: page.limit + 1 } : {}),
});

/**
 * The organization's kits by name, with where each is the default and how many surveys use it, for the
 * Brand kits page. Bounded by `BRAND_KIT_ORGANIZATION_LIMIT` and the workspaces' fresh kits.
 */
export const listBrandKits = async (organizationId: string): Promise<TBrandKitSummary[]> =>
  (await prisma.brandKit.findMany({ ...kitListArgs(organizationId), select: summarySelect })).map(toSummary);

/** One page of the organization's kits by name, each as `getBrandKit` reads it (the v3 list, ENG-7670). */
export const listBrandKitDetails = async (
  organizationId: string,
  page: TBrandKitPage
): Promise<{ kits: TBrandKit[]; hasMore: boolean }> => {
  const rows = await prisma.brandKit.findMany({ ...kitListArgs(organizationId, page), select: detailSelect });
  return { kits: rows.slice(0, page.limit).map(toDetail), hasMore: rows.length > page.limit };
};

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
 * An organization holds at most `BRAND_KIT_ORGANIZATION_LIMIT` kits (`BrandKitLimitReachedError`). The
 * organization row is locked so two creates can't both be the first kit, or both pass the limit.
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
      const count = await tx.brandKit.count({ where: { organizationId } });
      if (!isMultipleKitsAllowed && count > 0) throw new BrandKitsPlanRequiredError();
      if (count >= BRAND_KIT_ORGANIZATION_LIMIT) {
        throw new BrandKitLimitReachedError(count, BRAND_KIT_ORGANIZATION_LIMIT);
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

export { getBrandKitWorkspaceIds, invalidateBrandKitCaches } from "./kit-cache";

export type TBrandKitUpdate = {
  organizationId: string;
  brandKitId: string;
  /**
   * The kit's `updatedAt` from the caller's last read: the save applies only if the kit hasn't changed
   * since, else `BrandKitChangedError` (CODING_STANDARDS "API Design"). Left out, the save applies to the
   * kit as stored.
   */
  expectedUpdatedAt?: Date;
  name?: string;
  styling?: TWorkspaceStyling;
  logo?: TLogo | null;
  /** The kit CSS source; `null` removes it. Processed and plan-checked like workspace CSS (ENG-2949). */
  customCss?: TCustomCssInput | null;
  /** Where link surveys show the kit's logo (ENG-7668). */
  logoPlacement?: TBrandKitLogoPlacement;
  /** Who the CSS processing is charged to (the custom CSS budget). */
  principal?: string | null;
  /**
   * Where the kit can be picked (ENG-7666). Narrowing is refused with `BrandKitAvailabilityInUseError`
   * while a workspace it leaves still uses the kit; selected workspaces must be the organization's.
   */
  availability?: TBrandKitAvailabilityInput;
  /** The kit's favicon (ENG-7667); `null` removes it. */
  faviconUrl?: string | null;
  /** The kit's link preview image (ENG-7667); `null` removes it. */
  linkPreviewImageUrl?: string | null;
  /** `getRemoveBrandingPermission`: a new favicon or link preview image needs it. */
  isRemoveBrandingAllowed?: boolean;
};

/** The fields of a kit a save can change: the audit records them before and after. */
const UPDATABLE_FIELDS = [
  "name",
  "styling",
  "logo",
  "customCss",
  "logoPlacement",
  "faviconUrl",
  "linkPreviewImageUrl",
  "availability",
  "availableWorkspaceIds",
] as const satisfies ReadonlyArray<keyof TBrandKit>;

export type TBrandKitUpdatableFields = Pick<TBrandKit, (typeof UPDATABLE_FIELDS)[number]>;

const pickUpdatableFields = (kit: TBrandKit): TBrandKitUpdatableFields =>
  Object.fromEntries(UPDATABLE_FIELDS.map((field) => [field, kit[field]])) as TBrandKitUpdatableFields;

export type TBrandKitUpdateResult = {
  kit: TBrandKit;
  previous: TBrandKitUpdatableFields;
  customCssWarnings: TCustomCssWarning[];
};

const toJsonColumn = (value: TCustomCssStored | null) => value ?? Prisma.DbNull;

/**
 * Save a kit from the editor. It applies to every survey using the kit at once; the cached environment
 * state of every workspace the kit reaches is dropped after the commit. The kit row is locked for the
 * save, and what the save is checked and audited against (the precondition, the images gate, the previous
 * kit) is read under that lock. CSS is resolved against the stored revision outside the lock (the
 * processor is CPU-bound) and re-resolved under it only when another save changed it in between; a real
 * change keeps the replaced CSS as `customCssPrevious`. Throws `BrandKitChangedError` when the kit changed
 * since `expectedUpdatedAt`, `CustomCssPlanRequiredError` / `CustomCssInvalidError` for CSS it can't
 * store, and `BrandKitImagesPlanRequiredError` for a new favicon or link preview image without
 * remove-branding.
 */
export const updateBrandKit = async ({
  organizationId,
  brandKitId,
  expectedUpdatedAt,
  name,
  styling,
  logo,
  customCss,
  logoPlacement,
  principal,
  availability,
  faviconUrl,
  linkPreviewImageUrl,
  isRemoveBrandingAllowed = false,
}: TBrandKitUpdate): Promise<TBrandKitUpdateResult> => {
  const resolveCss = (existing: TCustomCssStored | null, charged?: string | null) =>
    resolveCustomCssWriteOrThrow({
      scope: "workspace",
      organizationId,
      existing,
      input: customCss ?? null,
      principal: charged,
    });
  // Only the CSS is read ahead of the lock, to process it outside; it is re-checked under the lock.
  let storedBefore: TCustomCssStored | null = null;
  let resolved: Awaited<ReturnType<typeof resolveCss>> | null = null;
  if (customCss !== undefined) {
    const unlocked = await prisma.brandKit.findFirst({
      where: { id: brandKitId, organizationId },
      select: { customCss: true },
    });
    if (!unlocked) throw new BrandKitNotFoundError();
    storedBefore = parseStoredCustomCss(unlocked.customCss);
    resolved = await resolveCss(storedBefore, principal);
  }

  let warnings: TCustomCssWarning[] = resolved?.warnings ?? [];
  let result: { before: TDetailRow; row: TDetailRow };
  try {
    result = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "BrandKit"
        WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (!locked) throw new BrandKitNotFoundError();
      const before = await tx.brandKit.findUniqueOrThrow({ where: { id: brandKitId }, select: detailSelect });
      if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new BrandKitChangedError(expectedUpdatedAt, before.updatedAt);
      }
      if (
        !isRemoveBrandingAllowed &&
        needsRemoveBrandingForImages(before, { faviconUrl, linkPreviewImageUrl })
      ) {
        throw new BrandKitImagesPlanRequiredError();
      }
      if (availability) {
        await writeAvailability(tx, {
          organizationId,
          brandKitId,
          current: before.availability,
          next: availability,
        });
      }

      let css = resolved;
      const current = parseStoredCustomCss(before.customCss);
      if (css && !isSameStoredCustomCss(current, storedBefore)) {
        css = await resolveCss(current);
        warnings = css.warnings;
      }
      const row = await tx.brandKit.update({
        where: { id: brandKitId },
        data: {
          ...(name === undefined ? {} : { name: toName(name) }),
          ...(styling === undefined ? {} : { styling }),
          ...(logo === undefined ? {} : { logo: logo ?? Prisma.DbNull }),
          ...(availability ? { availability: availability.type } : {}),
          ...(logoPlacement === undefined ? {} : { logoPlacement }),
          ...(faviconUrl === undefined ? {} : { faviconUrl }),
          ...(linkPreviewImageUrl === undefined ? {} : { linkPreviewImageUrl }),
          ...(css?.changed
            ? { customCss: toJsonColumn(css.stored), ...(current ? { customCssPrevious: current } : {}) }
            : {}),
        },
        select: detailSelect,
      });
      return { before, row };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new BrandKitNameTakenError();
    throw error;
  }

  // ADR-0066: the database triggers queued the availability edges; projecting them now makes the change
  // usable in the pickers at once.
  if (availability) await projectBrandKitsAfterCommit([brandKitId]);
  await invalidateBrandKitCaches(brandKitId);
  return {
    kit: toDetail(result.row),
    previous: pickUpdatableFields(toDetail(result.before)),
    customCssWarnings: warnings,
  };
};

/** What uses the kit, in every workspace or only in `workspaceIds`. */
const readUsage = async (
  tx: Prisma.TransactionClient,
  brandKitId: string,
  isOrganizationDefault: boolean,
  workspaceIds?: string[]
): Promise<TBrandKitUsage> => {
  const inWorkspaces = workspaceIds ? { workspaceId: { in: workspaceIds } } : {};
  const [surveys, surveyCount, workspaces] = await Promise.all([
    tx.survey.findMany({
      where: { brandKitId, ...inWorkspaces },
      select: { id: true, name: true, workspace: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: BRAND_KIT_IN_USE_SURVEYS_LIMIT,
    }),
    tx.survey.count({ where: { brandKitId, ...inWorkspaces } }),
    tx.workspace.findMany({
      where: { defaultBrandKitId: brandKitId, ...(workspaceIds ? { id: { in: workspaceIds } } : {}) },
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
 * Write the kit's availability inside the save's transaction, the kit row locked. Selected workspaces must
 * be the organization's. The workspaces the kit leaves (every other workspace when it was available in all)
 * must not use it: their surveys and Workspace default kits are listed in the refusal. The Organization
 * default kit may be narrowed too: setting it never widened it, and new workspaces are added on creation.
 * A survey or Workspace default write that picks the kit takes a share lock on the kit row and re-reads
 * its availability inside its own transaction (`lockBrandKitForUse`), so it serializes with this one: it
 * either lands first and is listed here, or waits and is refused.
 */
const writeAvailability = async (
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
    const usage = await readUsage(tx, brandKitId, false, leaving);
    if (usage.surveyCount > 0 || usage.workspaces.length > 0) {
      throw new BrandKitAvailabilityInUseError(usage);
    }
  }

  await tx.brandKitWorkspace.deleteMany({ where: { brandKitId, workspaceId: { notIn: selected } } });
  await tx.brandKitWorkspace.createMany({
    data: selected.map((workspaceId) => ({ brandKitId, workspaceId })),
    skipDuplicates: true,
  });
};

/**
 * Every workspace of the organization, by name, as the kit editor's Settings tab lists them: whether the
 * kit is available there, the workspace's Workspace default kit and how many of its surveys use this kit.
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

  const [workspaces, counts] = await Promise.all([
    prisma.workspace.findMany({
      where: { organizationId },
      select: { id: true, name: true, defaultBrandKit: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    prisma.survey.groupBy({ by: ["workspaceId"], where: { brandKitId }, _count: { _all: true } }),
  ]);
  const selected = new Set(kit.workspaces.map(({ workspaceId }) => workspaceId));
  const countByWorkspace = new Map(counts.map((row) => [row.workspaceId, row._count._all]));
  return workspaces.map(({ id, name, defaultBrandKit }) => ({
    id,
    name,
    isAvailable: kit.availability === "all" || selected.has(id),
    defaultBrandKit,
    surveyCount: countByWorkspace.get(id) ?? 0,
  }));
};

/**
 * Make the kit the Organization default kit (ENG-7666): workspaces created from now on start with it and
 * are added to it. It changes neither the kit's availability nor any existing workspace. The organization
 * row is locked as the new-workspace trigger locks it, so a workspace created meanwhile gets one default or
 * the other. Returns the kit it replaced. Throws `BrandKitNotFoundError` for a kit the organization doesn't
 * have.
 */
export const setOrganizationDefaultBrandKit = async (
  organizationId: string,
  brandKitId: string
): Promise<{ previousBrandKitId: string | null }> =>
  prisma.$transaction(async (tx) => {
    const [organization] = await tx.$queryRaw<{ defaultBrandKitId: string | null }[]>`
      SELECT "defaultBrandKitId" FROM "Organization" WHERE "id" = ${organizationId} FOR NO KEY UPDATE
    `;
    if (!organization) throw new BrandKitNotFoundError();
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
 * The fresh kit a new workspace got because its organization has no Organization default kit (the
 * `brand_kit_workspace_default` trigger, ENG-7660), so the create flow can tell its creator; `null` when the
 * workspace started with the Organization default kit, or is unknown.
 */
export const getFreshBrandKit = async (workspaceId: string): Promise<{ id: string; name: string } | null> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      organization: { select: { defaultBrandKitId: true } },
      defaultBrandKit: { select: { id: true, name: true } },
    },
  });
  if (!workspace || workspace.defaultBrandKit.id === workspace.organization.defaultBrandKitId) return null;
  return workspace.defaultBrandKit;
};

/** What a deleted kit was, for the audit: read under the delete's lock. */
export type TDeletedBrandKit = Pick<TBrandKit, "name" | "styling" | "logo">;

/**
 * Delete a kit nothing uses, and answer what it was; its images filed under it go too. A kit used by a survey or as a Workspace default
 * kit, or the Organization default kit, throws `BrandKitInUseError` with what uses it. The kit row is
 * locked and read under the lock; the NO ACTION foreign keys refuse a use that lands after the check,
 * which answers the same error.
 */
export const deleteBrandKit = async (organizationId: string, brandKitId: string): Promise<TDeletedBrandKit> => {
  let deleted: TDeletedBrandKit;
  try {
    deleted = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "BrandKit"
        WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (!locked) throw new BrandKitNotFoundError();
      const deleted = await tx.brandKit.findUniqueOrThrow({
        where: { id: brandKitId },
        select: { name: true, styling: true, logo: true },
      });
      const isOrganizationDefault =
        (await tx.organization.count({ where: { id: organizationId, defaultBrandKitId: brandKitId } })) > 0;
      const usage = await readUsage(tx, brandKitId, isOrganizationDefault);
      if (usage.isOrganizationDefault || usage.surveyCount > 0 || usage.workspaces.length > 0) {
        throw new BrandKitInUseError(usage);
      }
      await tx.brandKit.delete({ where: { id: brandKitId } });
      return { name: deleted.name, styling: deleted.styling, logo: deleted.logo ?? null };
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
  // Decision 4: a kit's images go with the kit.
  await deleteBrandKitFilesBestEffort(brandKitId);
  return deleted;
};

/**
 * The workspace the kit editor previews in, validates CSS against and uploads background images to: a
 * workspace whose default the kit is, else the organization's oldest workspace; owners and managers may
 * write to every workspace of their organization. `null` for an organization without workspaces. The
 * kit's logo, favicon and link preview image are filed under the kit instead (`kit-storage.ts`).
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
