import "server-only";
import { prisma } from "@formbricks/database";
import { isForeignKeyConstraintError, isUniqueConstraintError } from "@formbricks/database/errors";
import { type BrandKitGetPayload, Prisma } from "@formbricks/database/prisma";
import type { TCustomCssInput, TCustomCssStored, TCustomCssWarning } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import {
  classifyCustomCssChange,
  isSameStoredCustomCss,
  parseStoredCustomCss,
  resolveCustomCssWriteOrThrow,
} from "@/modules/custom-css/lib/service";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import { type TBrandKitEmailPatch, mergeBrandKitEmail, toBrandKitEmail } from "../email-style";
import {
  BRAND_KIT_ORGANIZATION_LIMIT,
  type TBrandKit,
  type TBrandKitAvailabilityInput,
  type TBrandKitLogoPlacement,
  type TBrandKitSummary,
} from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import { sanitizeBrandKitEmailFooter } from "./email-footer";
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
  BrandKitReplacementInvalidError,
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
import { isBrandKitUsed, readUsage, writeAvailability } from "./kit-usage";
import { countBrandKitWorkflows, moveWorkflowSteps } from "./workflow-usage";

/**
 * Kit CRUD for Organization settings › Brand kits (ENG-7662). Authorization is the caller's: owners and
 * managers (`brandKit.manage`, see `authorization.ts`). Every function is scoped by the organization, so a
 * kit of another organization is not found.
 */

// The shared brand color must clear 3:1 on both cards. Keep existing kits on their saved colors or fallbacks.
const NEW_KIT_BRAND_COLOR = "#2563eb";
export const NEW_KIT_STYLING: TWorkspaceStyling = {
  allowStyleOverwrite: true,
  pageFont: true,
  brandColor: { light: NEW_KIT_BRAND_COLOR },
  buttonBgColor: { light: NEW_KIT_BRAND_COLOR },
  progressIndicatorBgColor: { light: NEW_KIT_BRAND_COLOR },
};

const summarySelect = {
  id: true,
  name: true,
  styling: true,
  logo: true,
  faviconUrl: true,
  availability: true,
  defaultForOrganization: { select: { id: true } },
  defaultForWorkspaces: { select: { id: true, name: true }, orderBy: { name: "asc" } },
  // Only a Pop-up names a kit on its creative row (ADR 0109).
  _count: { select: { surveys: true, creatives: true } },
} as const;

type TSummaryRow = Omit<BrandKitGetPayload<{ select: typeof summarySelect }>, "styling" | "logo"> &
  Pick<TBrandKitSummary, "styling" | "logo">;

/** How many workflows use each kit (`countBrandKitWorkflows`); a kit none uses is absent. */
type TWorkflowCounts = ReadonlyMap<string, number>;

const toSummary = (row: TSummaryRow, workflowCounts: TWorkflowCounts): TBrandKitSummary => ({
  id: row.id,
  name: row.name,
  styling: row.styling,
  logo: row.logo ?? null,
  faviconUrl: row.faviconUrl,
  availability: row.availability,
  isOrganizationDefault: row.defaultForOrganization !== null,
  defaultForWorkspaces: row.defaultForWorkspaces,
  surveyCount: row._count.surveys,
  workflowCount: workflowCounts.get(row.id) ?? 0,
  popupCount: row._count.creatives,
});

const detailSelect = {
  ...summarySelect,
  workspaces: { select: { workspaceId: true }, orderBy: { workspaceId: "asc" } },
  customCss: true,
  linkPreviewImageUrl: true,
  logoPlacement: true,
  email: true,
  updatedAt: true,
} as const;

type TDetailRow = BrandKitGetPayload<{ select: typeof detailSelect }>;

const toDetail = (row: TDetailRow, workflowCounts: TWorkflowCounts): TBrandKit => ({
  ...toSummary(row, workflowCounts),
  availableWorkspaceIds:
    row.availability === "workspaces" ? row.workspaces.map(({ workspaceId }) => workspaceId) : [],
  customCss: toCustomCssSource(parseStoredCustomCss(row.customCss)),
  linkPreviewImageUrl: row.linkPreviewImageUrl,
  logoPlacement: row.logoPlacement,
  email: toBrandKitEmail(row.email),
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
 * The organization's kits by name, with where each is the default and how many surveys and workflows use
 * it, for the Brand kits page. Bounded by `BRAND_KIT_ORGANIZATION_LIMIT` and the workspaces' fresh kits;
 * the workflow counts are one query for the organization (`countBrandKitWorkflows`).
 */
export const listBrandKits = async (organizationId: string): Promise<TBrandKitSummary[]> => {
  const [rows, workflowCounts] = await Promise.all([
    prisma.brandKit.findMany({ ...kitListArgs(organizationId), select: summarySelect }),
    countBrandKitWorkflows(prisma, organizationId),
  ]);
  return rows.map((row) => toSummary(row, workflowCounts));
};

/** One page of the organization's kits by name, each as `getBrandKit` reads it (the v3 list, ENG-7670). */
export const listBrandKitDetails = async (
  organizationId: string,
  page: TBrandKitPage
): Promise<{ kits: TBrandKit[]; hasMore: boolean }> => {
  const rows = await prisma.brandKit.findMany({ ...kitListArgs(organizationId, page), select: detailSelect });
  const kits = rows.slice(0, page.limit);
  const workflowCounts = await countBrandKitWorkflows(
    prisma,
    organizationId,
    kits.map(({ id }) => id)
  );
  return { kits: kits.map((row) => toDetail(row, workflowCounts)), hasMore: rows.length > page.limit };
};

/** One kit of the organization, as the editor edits it; `null` when the organization has no such kit. */
export const getBrandKit = async (organizationId: string, brandKitId: string): Promise<TBrandKit | null> => {
  const [row, workflowCounts] = await Promise.all([
    prisma.brandKit.findFirst({ where: { id: brandKitId, organizationId }, select: detailSelect }),
    countBrandKitWorkflows(prisma, organizationId, [brandKitId]),
  ]);
  return row ? toDetail(row, workflowCounts) : null;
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
 * organization already has one, another needs `isMultipleKitsAllowed` (the `brand-kits` feature).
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
  /**
   * The email style (ENG-7911), merged into the stored one: each field left out stays, `null` follows the
   * survey style again; `email: null` resets every field. Footer HTML is sanitized here, on write.
   */
  email?: TBrandKitEmailPatch | null;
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
  "email",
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
    | "email"
  >,
  lockedStorageIds: ReadonlySet<string>
): void => {
  const { brandKitId, expectedUpdatedAt, logo, styling, faviconUrl, linkPreviewImageUrl, email } = update;
  if (expectedUpdatedAt && before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    throw new BrandKitChangedError(expectedUpdatedAt, before.updatedAt);
  }
  const unplaceable = findUnplaceableKitImageField(
    brandKitId,
    before,
    { logo, styling, faviconUrl, linkPreviewImageUrl, email },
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

/** An email style patch with its footer HTML sanitized as it is stored (`sanitizeBrandKitEmailFooter`). */
const toSanitizedEmailPatch = (
  email: TBrandKitEmailPatch | null | undefined
): TBrandKitEmailPatch | null | undefined =>
  typeof email?.footer === "string" ? { ...email, footer: sanitizeBrandKitEmailFooter(email.footer) } : email;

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
  email: emailInput,
}: TBrandKitUpdate): Promise<TBrandKitUpdateResult> => {
  const email = toSanitizedEmailPatch(emailInput);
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
  let result: { before: TDetailRow; row: TDetailRow; workflowCounts: TWorkflowCounts };
  try {
    result = await prisma.$transaction(async (tx) => {
      // The workspaces whose files the save names are locked before the kit, as workspace deletion takes
      // them: a deletion either commits first (the save then refuses the file) or waits for the save
      // (and then keeps the file for the kit).
      const lockedStorageIds = await lockKitImageWorkspaces(
        tx,
        organizationId,
        kitImageStorageIds(brandKitId, { logo, styling, faviconUrl, linkPreviewImageUrl, email })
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
          email,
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
          // Merged into the style read under the lock, so a concurrent save's other fields stay.
          ...(email === undefined ? {} : { email: mergeBrandKitEmail(before.email, email) ?? Prisma.DbNull }),
          ...(css?.changed
            ? { customCss: toJsonColumn(css.stored), ...(current ? { customCssPrevious: current } : {}) }
            : {}),
        },
        select: detailSelect,
      });
      // Read under the save, for the saved toast ("# surveys and # workflows use it").
      const workflowCounts = await countBrandKitWorkflows(tx, organizationId, [brandKitId]);
      return { before, row, workflowCounts };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new BrandKitNameTakenError();
    throw error;
  }

  // ADR-0068: the database triggers queued the availability edges; projecting them now makes the change
  // usable in the pickers at once.
  if (availability) await projectBrandKitsAfterCommit([brandKitId]);
  await invalidateBrandKitCaches(brandKitId);
  return {
    kit: toDetail(result.row, result.workflowCounts),
    previous: pickUpdatableFields(toDetail(result.before, result.workflowCounts)),
    customCssWarnings: warnings,
  };
};

/** What a delete moved to the replacement kit, for the audit. */
export type TBrandKitReplacement = {
  brandKitId: string;
  surveysMoved: number;
  /** Workflows whose draft or a version had a Send email step on the deleted kit, archived ones too. */
  workflowsMoved: number;
  workspacesMoved: number;
  /** Pop-ups on the deleted kit (ADR 0109), archived ones too. */
  popupsMoved: number;
  organizationDefaultMoved: boolean;
};

/** What a deleted kit was, for the audit: read under the delete's lock, with what moved when it was replaced. */
export type TDeletedBrandKit = Pick<TBrandKit, "name" | "styling" | "logo"> & {
  replacement?: TBrandKitReplacement;
};

type TDeleteTarget = { organizationId: string; brandKitId: string; replacementBrandKitId?: string };

/**
 * Lock the deleted kit and its replacement `FOR UPDATE`, in id order so two merges in opposite directions
 * can't deadlock. The replacement's lock holds off a save that narrows its availability and a delete of
 * it, and makes a survey or default write that picks it wait (`lockBrandKitForUse`) until the move
 * commits. Throws `BrandKitNotFoundError` for the deleted kit and `BrandKitReplacementInvalidError` for
 * a replacement that is not a kit of the organization.
 */
const lockKitAndReplacement = async (
  tx: Prisma.TransactionClient,
  { organizationId, brandKitId, replacementBrandKitId }: TDeleteTarget
): Promise<void> => {
  const ids = replacementBrandKitId ? [brandKitId, replacementBrandKitId] : [brandKitId];
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "BrandKit"
    WHERE "id" IN (${Prisma.join(ids)}) AND "organizationId" = ${organizationId}
    ORDER BY "id"
    FOR UPDATE
  `;
  if (!locked.some(({ id }) => id === brandKitId)) throw new BrandKitNotFoundError();
  if (replacementBrandKitId && !locked.some(({ id }) => id === replacementBrandKitId)) {
    throw new BrandKitReplacementInvalidError();
  }
};

/**
 * Move everything that uses the deleted kit to the replacement, in the delete's transaction and with one
 * statement per kind of use, whatever the count. Workflows move in every draft and version, archived ones
 * too (ADR 0097), and each one whose draft moved has its `updatedAt` moved on, so an open editor sees a
 * conflict instead of saving the deleted kit back. A kit available in selected workspaces (an upgraded kit
 * is available only in its own workspace) is made available in every workspace that moved to it, so no
 * survey, workflow or Workspace default kit ends up with a kit unavailable there. Both kits are locked.
 */
const moveUsesToReplacement = async (
  tx: Prisma.TransactionClient,
  { organizationId, brandKitId, replacementBrandKitId }: TDeleteTarget & { replacementBrandKitId: string }
): Promise<TBrandKitReplacement & { availabilityExtended: boolean }> => {
  const [surveyWorkspaces, popupWorkspaces, defaultWorkspaces, replacement, workflows] = await Promise.all([
    tx.survey.groupBy({ by: ["workspaceId"], where: { brandKitId } }),
    tx.creative.groupBy({ by: ["workspaceId"], where: { brandKitId } }),
    tx.workspace.findMany({ where: { defaultBrandKitId: brandKitId }, select: { id: true } }),
    tx.brandKit.findUniqueOrThrow({ where: { id: replacementBrandKitId }, select: { availability: true } }),
    moveWorkflowSteps(tx, { organizationId, brandKitId, toBrandKitId: replacementBrandKitId }),
  ]);
  const affectedWorkspaceIds = [
    ...new Set([
      ...surveyWorkspaces.map(({ workspaceId }) => workspaceId),
      ...popupWorkspaces.map(({ workspaceId }) => workspaceId),
      ...defaultWorkspaces.map(({ id }) => id),
      ...workflows.workspaceIds,
    ]),
  ];
  const availabilityExtended = replacement.availability === "workspaces" && affectedWorkspaceIds.length > 0;
  if (availabilityExtended) {
    await tx.brandKitWorkspace.createMany({
      data: affectedWorkspaceIds.map((workspaceId) => ({ brandKitId: replacementBrandKitId, workspaceId })),
      skipDuplicates: true,
    });
  }
  const [surveys, popups, workspaces, organization] = await Promise.all([
    tx.survey.updateMany({ where: { brandKitId }, data: { brandKitId: replacementBrandKitId } }),
    tx.creative.updateMany({ where: { brandKitId }, data: { brandKitId: replacementBrandKitId } }),
    tx.workspace.updateMany({
      where: { defaultBrandKitId: brandKitId },
      data: { defaultBrandKitId: replacementBrandKitId },
    }),
    tx.organization.updateMany({
      where: { id: organizationId, defaultBrandKitId: brandKitId },
      data: { defaultBrandKitId: replacementBrandKitId },
    }),
  ]);
  return {
    brandKitId: replacementBrandKitId,
    surveysMoved: surveys.count,
    workflowsMoved: workflows.workflowIds.length,
    workspacesMoved: workspaces.count,
    popupsMoved: popups.count,
    organizationDefaultMoved: organization.count > 0,
    availabilityExtended,
  };
};

/**
 * Delete a kit, and answer what it was; its images filed under it go too. A kit nothing uses is deleted
 * as is. A kit used by a survey, a Pop-up (ADR 0109), a workflow (ADR 0097) or as a Workspace default kit,
 * or the Organization default kit, throws `BrandKitInUseError` with what uses it, unless
 * `replacementBrandKitId` names another kit of the organization: its surveys, Pop-ups, workflows,
 * Workspace defaults and Organization default move to that kit in the same transaction
 * (`moveUsesToReplacement`), so no survey or Pop-up is left without a kit. Without
 * a replacement, steps that don't count as use (archived workflows, versions that aren't live) move to
 * their workspace's default kit in the same transaction, so a restored workflow never names a gone kit. The kit rows are locked and
 * read under the lock; the NO ACTION foreign keys refuse a use that lands after the check, which answers
 * the same error.
 */
export const deleteBrandKit = async (
  organizationId: string,
  brandKitId: string,
  replacementBrandKitId?: string
): Promise<TDeletedBrandKit> => {
  if (replacementBrandKitId === brandKitId) throw new BrandKitReplacementInvalidError();
  let result: TDeletedBrandKit;
  let legacyKeys: string[] = [];
  let availabilityExtended = false;
  try {
    result = await prisma.$transaction(async (tx) => {
      await lockKitAndReplacement(tx, { organizationId, brandKitId, replacementBrandKitId });
      const deleted = await tx.brandKit.findUniqueOrThrow({
        where: { id: brandKitId },
        select: {
          name: true,
          styling: true,
          logo: true,
          faviconUrl: true,
          linkPreviewImageUrl: true,
          email: true,
        },
      });
      let replacement: TBrandKitReplacement | undefined;
      if (replacementBrandKitId) {
        ({ availabilityExtended, ...replacement } = await moveUsesToReplacement(tx, {
          organizationId,
          brandKitId,
          replacementBrandKitId,
        }));
      } else {
        const isOrganizationDefault =
          (await tx.organization.count({ where: { id: organizationId, defaultBrandKitId: brandKitId } })) > 0;
        const usage = await readUsage(tx, { organizationId, brandKitId, isOrganizationDefault });
        if (isBrandKitUsed(usage)) throw new BrandKitInUseError(usage);
        await moveWorkflowSteps(tx, { organizationId, brandKitId, toBrandKitId: null });
      }
      await tx.brandKit.delete({ where: { id: brandKitId } });
      // Surveys that copied the kit's styling keep their background: it moves to their workspace.
      await moveKitFilesToSurveys(tx, { organizationId, brandKitId });
      // An upgraded kit's logo is filed under its workspace: it goes too once nothing else shows it.
      legacyKeys = await selectUnreferencedLegacyKitKeys(tx, { organizationId, brandKitId, kit: deleted });
      return {
        name: deleted.name,
        styling: deleted.styling as TWorkspaceStyling,
        logo: (deleted.logo as TLogo | null) ?? null,
        ...(replacement ? { replacement } : {}),
      };
    });
  } catch (error) {
    if (isForeignKeyConstraintError(error)) {
      const usage = await readUsage(prisma, {
        organizationId,
        brandKitId,
        isOrganizationDefault:
          (await prisma.organization.count({
            where: { id: organizationId, defaultBrandKitId: brandKitId },
          })) > 0,
      });
      throw new BrandKitInUseError(usage);
    }
    throw error;
  }
  if (result.replacement) {
    // ADR-0068: the triggers queued the new availability edges; projecting now makes the moved surveys'
    // kit usable at once. The moved surveys now resolve through the replacement, so its caches go.
    if (availabilityExtended) await projectBrandKitsAfterCommit([result.replacement.brandKitId]);
    await invalidateBrandKitCaches(result.replacement.brandKitId);
  }
  // Decision 4: a kit's images go with the kit.
  await deleteBrandKitFilesBestEffort(brandKitId, legacyKeys);
  return result;
};
