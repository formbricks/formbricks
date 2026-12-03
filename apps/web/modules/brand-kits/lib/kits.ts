import "server-only";
import { prisma } from "@formbricks/database";
import { type BrandKitGetPayload, Prisma } from "@formbricks/database/prisma";
import type { TCustomCssInput, TCustomCssStored, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { isUniqueConstraintError } from "@/lib/utils/prisma-error";
import {
  classifyCustomCssChange,
  isSameStoredCustomCss,
  parseStoredCustomCss,
  resolveCustomCssWriteOrThrow,
} from "@/modules/custom-css/lib/service";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import {
  BRAND_KIT_ORGANIZATION_LIMIT,
  type TBrandKit,
  type TBrandKitAvailabilityInput,
  type TBrandKitLogoPlacement,
  type TBrandKitSummary,
} from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import { invalidateBrandKitCaches } from "./kit-cache";
import {
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import { needsRemoveBrandingForImages } from "./kit-images";
import {
  deleteBrandKitFilesBestEffort,
  findUnplaceableKitImageField,
  kitImageStorageIds,
  lockKitImageWorkspaces,
  moveKitFilesToSurveys,
  selectUnreferencedLegacyKitKeys,
} from "./kit-storage";
import { readUsage, writeAvailability } from "./kit-usage";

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

type TSummaryRow = BrandKitGetPayload<{ select: typeof summarySelect }>;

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

type TDetailRow = BrandKitGetPayload<{ select: typeof detailSelect }>;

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

export { brandKitWorkspaceIdBatches, invalidateBrandKitCaches } from "./kit-cache";
export {
  countBrandKitSurveysInWorkspaces,
  getBrandKitPreviewWorkspaceId,
  getBrandKitWorkspaces,
  setOrganizationDefaultBrandKit,
} from "./kit-usage";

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
 * Refuses a save under the kit's lock: the kit changed since the caller's read (`BrandKitChangedError`),
 * a new image stored outside the kit and its organization's workspaces (`BrandKitImageLocationError`),
 * or a new favicon or link preview
 * image without remove-branding (`BrandKitImagesPlanRequiredError`).
 */
const assertKitSavable = (
  before: TDetailRow,
  update: Pick<
    TBrandKitUpdate,
    | "brandKitId"
    | "expectedUpdatedAt"
    | "logo"
    | "styling"
    | "faviconUrl"
    | "linkPreviewImageUrl"
    | "isRemoveBrandingAllowed"
  >,
  lockedStorageIds: ReadonlySet<string>
): void => {
  const { brandKitId, expectedUpdatedAt, logo, styling, faviconUrl, linkPreviewImageUrl } = update;
  if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    throw new BrandKitChangedError(expectedUpdatedAt, before.updatedAt);
  }
  const unplaceable = findUnplaceableKitImageField(
    brandKitId,
    before,
    { logo, styling, faviconUrl, linkPreviewImageUrl },
    lockedStorageIds
  );
  if (unplaceable) throw new BrandKitImageLocationError(unplaceable);
  if (
    !update.isRemoveBrandingAllowed &&
    needsRemoveBrandingForImages(before, { faviconUrl, linkPreviewImageUrl })
  ) {
    throw new BrandKitImagesPlanRequiredError();
  }
};

/** The plain fields a save writes; each one left out stays as it is. */
const toKitFieldsData = (
  update: Pick<
    TBrandKitUpdate,
    "name" | "styling" | "logo" | "logoPlacement" | "faviconUrl" | "linkPreviewImageUrl"
  >
) => ({
  ...(update.name === undefined ? {} : { name: toName(update.name) }),
  ...(update.styling === undefined ? {} : { styling: update.styling }),
  ...(update.logo === undefined ? {} : { logo: update.logo ?? Prisma.DbNull }),
  ...(update.logoPlacement === undefined ? {} : { logoPlacement: update.logoPlacement }),
  ...(update.faviconUrl === undefined ? {} : { faviconUrl: update.faviconUrl }),
  ...(update.linkPreviewImageUrl === undefined ? {} : { linkPreviewImageUrl: update.linkPreviewImageUrl }),
});

/**
 * Save a kit from the editor. It applies to every survey using the kit at once; the cached environment
 * state of every workspace the kit reaches is dropped after the commit. The kit row is locked for the
 * save, and what the save is checked and audited against (the precondition, the images gate, the previous
 * kit) is read under that lock. CSS is resolved against the stored revision outside the lock (the
 * processor is CPU-bound) and re-resolved under it only when another save changed it in between; a real
 * change keeps the replaced CSS as `customCssPrevious`. Throws `BrandKitChangedError` when the kit changed
 * since `expectedUpdatedAt`, `CustomCssPlanRequiredError` / `CustomCssInvalidError` for CSS it can't
 * store, `BrandKitImageLocationError` for a new image stored outside the kit and its organization's
 * workspaces, and
 * `BrandKitImagesPlanRequiredError` for a new favicon or link preview image without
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
  // Processing is charged to `principal` at most once per save: the pass that first sees the input as an
  // edit is charged, so a free first pass (unchanged CSS) that turns into an edit under the lock is
  // charged then, and an edit re-resolved after a concurrent change is not charged twice.
  let uncharged = principal ?? null;
  const resolveCss = (existing: TCustomCssStored | null) => {
    const charged = uncharged;
    if (classifyCustomCssChange(existing, customCss ?? null) === "edit") uncharged = null;
    return resolveCustomCssWriteOrThrow({
      scope: "workspace",
      organizationId,
      existing,
      input: customCss ?? null,
      principal: charged,
    });
  };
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
    resolved = await resolveCss(storedBefore);
  }

  let warnings: TCustomCssWarning[] = resolved?.warnings ?? [];
  let result: { before: TDetailRow; row: TDetailRow };
  try {
    result = await prisma.$transaction(async (tx) => {
      // The workspaces whose files the save names are locked before the kit, as workspace deletion takes
      // them: a deletion either commits first (the save then refuses the file) or waits for the save
      // (and then keeps the file for the kit).
      const lockedStorageIds = await lockKitImageWorkspaces(
        tx,
        organizationId,
        kitImageStorageIds(brandKitId, { logo, styling, faviconUrl, linkPreviewImageUrl })
      );
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "BrandKit"
        WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId}
        FOR UPDATE
      `;
      if (!locked) throw new BrandKitNotFoundError();
      const before = await tx.brandKit.findUniqueOrThrow({ where: { id: brandKitId }, select: detailSelect });
      assertKitSavable(
        before,
        {
          brandKitId,
          expectedUpdatedAt,
          logo,
          styling,
          faviconUrl,
          linkPreviewImageUrl,
          isRemoveBrandingAllowed,
        },
        lockedStorageIds
      );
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
          ...toKitFieldsData({ name, styling, logo, logoPlacement, faviconUrl, linkPreviewImageUrl }),
          ...(availability ? { availability: availability.type } : {}),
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

/** What a deleted kit was, for the audit: read under the delete's lock. */
export type TDeletedBrandKit = Pick<TBrandKit, "name" | "styling" | "logo">;

/**
 * Delete a kit nothing uses, and answer what it was; its images filed under it go too. A kit used by a survey or as a Workspace default
 * kit, or the Organization default kit, throws `BrandKitInUseError` with what uses it. The kit row is
 * locked and read under the lock; the NO ACTION foreign keys refuse a use that lands after the check,
 * which answers the same error.
 */
export const deleteBrandKit = async (
  organizationId: string,
  brandKitId: string
): Promise<TDeletedBrandKit> => {
  let deleted: TDeletedBrandKit;
  let legacyKeys: string[] = [];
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
        select: { name: true, styling: true, logo: true, faviconUrl: true, linkPreviewImageUrl: true },
      });
      const isOrganizationDefault =
        (await tx.organization.count({ where: { id: organizationId, defaultBrandKitId: brandKitId } })) > 0;
      const usage = await readUsage(tx, brandKitId, isOrganizationDefault);
      if (usage.isOrganizationDefault || usage.surveyCount > 0 || usage.workspaces.length > 0) {
        throw new BrandKitInUseError(usage);
      }
      await tx.brandKit.delete({ where: { id: brandKitId } });
      // Surveys that copied the kit's styling keep their background: it moves to their workspace.
      await moveKitFilesToSurveys(tx, { organizationId, brandKitId });
      // An upgraded kit's logo is filed under its workspace: it goes too once nothing else shows it.
      legacyKeys = await selectUnreferencedLegacyKitKeys(tx, { organizationId, brandKitId, kit: deleted });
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
  await deleteBrandKitFilesBestEffort(brandKitId, legacyKeys);
  return deleted;
};
