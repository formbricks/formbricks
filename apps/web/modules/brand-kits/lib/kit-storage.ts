import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { deleteFile, deleteFilesByPrefix } from "@formbricks/storage";
import { parseStorageFileUrl } from "@/modules/storage/utils";
import type { TBrandKitImageField } from "./kit-errors";

/**
 * A brand kit's images (logo, favicon, link preview image, background) are filed under the kit,
 * `{brandKitId}/public/…` (Decision 4: "their images go with the kit"), not under a workspace: deleting a
 * workspace leaves them, deleting the kit removes them. Kits upgraded from a workspace keep their logo
 * where it was uploaded, under that workspace (or the environment it was migrated from). Those files are
 * kept when the workspace is deleted while a kit still shows them, served to that kit, and deleted with
 * the kit once nothing else shows them.
 */

type TDb = Prisma.TransactionClient | typeof prisma;

/** The image fields of a kit, as stored. */
export type TBrandKitImageFields = Readonly<{
  logo: unknown;
  faviconUrl: string | null;
  linkPreviewImageUrl: string | null;
  styling: unknown;
}>;

const MAX_JSON_DEPTH = 8;

/** Every string in `value`, walking nested objects and arrays. */
const stringsIn = (value: unknown, depth = 0): string[] => {
  if (depth > MAX_JSON_DEPTH || value === null || value === undefined) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "object") return Object.values(value).flatMap((item) => stringsIn(item, depth + 1));
  return [];
};

/** The storage key of a public storage file URL; `null` for anything else, or a name that does not decode. */
const publicStorageKeyOf = (url: string): string | null => {
  const parsed = parseStorageFileUrl(url);
  if (parsed?.accessType !== "public") return null;
  try {
    return `${parsed.storageId}/public/${decodeURIComponent(parsed.fileName)}`;
  } catch {
    // A name that does not decode reaches no object.
    return null;
  }
};

/**
 * The storage keys of the public files the strings in `value` point at (`/storage/{id}/public/{file}`,
 * relative or absolute), walking nested objects and arrays. The key is the one the storage route reads:
 * `{id}/public/{file name, decoded once}`.
 */
export const publicStorageKeysIn = (value: unknown): Set<string> => {
  const keys = new Set<string>();
  for (const url of stringsIn(value)) {
    const key = publicStorageKeyOf(url);
    if (key) keys.add(key);
  }
  return keys;
};

const IMAGE_FIELDS: ReadonlyArray<TBrandKitImageField> = [
  "logo",
  "faviconUrl",
  "linkPreviewImageUrl",
  "styling",
];

/**
 * The first image field of a save that names a stored file the kit can't keep: one outside the kit's own
 * public folder (`/storage/{brandKitId}/public/…`) that the kit does not already show. `null` when the
 * save is fine: the kit's own uploads, http(s) URLs, removals, and images it already shows (an upgraded
 * kit's logo under its workspace). Workspace deletion keeps only the files kits show when it reads them,
 * so a save adding a reference to a workspace's file could race it; refusing new ones closes that race.
 */
export const findForeignKitImageField = (
  brandKitId: string,
  stored: TBrandKitImageFields,
  update: Partial<TBrandKitImageFields>
): TBrandKitImageField | null => {
  const shown = brandKitImageKeys(stored);
  const isKept = (url: string): boolean => {
    const parsed = parseStorageFileUrl(url);
    if (!parsed) return true;
    const key = publicStorageKeyOf(url);
    return key !== null && (parsed.storageId === brandKitId || shown.has(key));
  };
  return (
    IMAGE_FIELDS.find((field) => update[field] !== undefined && !stringsIn(update[field]).every(isKept)) ??
    null
  );
};

/** Every public storage file a kit shows: its logo, favicon, link preview image and styling (background). */
export const brandKitImageKeys = (kit: TBrandKitImageFields): Set<string> =>
  publicStorageKeysIn([kit.logo, kit.faviconUrl, kit.linkPreviewImageUrl, kit.styling]);

const storageIdOf = (key: string): string => key.slice(0, key.indexOf("/"));

const storagePatterns = (storageIds: ReadonlyArray<string>): string[] =>
  storageIds.map((id) => `%/storage/${id}/public/%`);

/**
 * The keys under `storageIds` that kits still show, read from the kits whose image fields mention one of
 * those storage folders. Scoped to `organizationId` when given (kits never show another organization's
 * files), and leaving out `exceptBrandKitId`.
 */
export const readKitReferencedKeys = async (
  db: TDb,
  {
    storageIds,
    organizationId,
    exceptBrandKitId,
  }: { storageIds: ReadonlyArray<string>; organizationId?: string; exceptBrandKitId?: string }
): Promise<Set<string>> => {
  if (storageIds.length === 0) return new Set();
  const kits = await db.$queryRaw<TBrandKitImageFields[]>`
    SELECT "logo", "faviconUrl", "linkPreviewImageUrl", "styling" FROM "BrandKit"
    WHERE (${organizationId ?? null}::TEXT IS NULL OR "organizationId" = ${organizationId ?? null})
      AND "id" <> ${exceptBrandKitId ?? ""}
      AND concat_ws(' ', "logo"::TEXT, "faviconUrl", "linkPreviewImageUrl", "styling"::TEXT)
        LIKE ANY(${storagePatterns(storageIds)}::TEXT[])
  `;
  const wanted = new Set(storageIds);
  const keys = new Set<string>();
  for (const kit of kits) {
    for (const key of brandKitImageKeys(kit)) if (wanted.has(storageIdOf(key))) keys.add(key);
  }
  return keys;
};

/**
 * The keys under a workspace's storage folder (its id, or the environment id it was migrated from) that
 * the workspace itself still shows: its legacy logo and theme columns, which the previous release still
 * reads, and its surveys' styling.
 */
const readWorkspaceReferencedKeys = async (db: TDb, storageId: string): Promise<Set<string>> => {
  const [pattern] = storagePatterns([storageId]);
  const rows = await db.$queryRaw<{ value: unknown }[]>`
    SELECT jsonb_build_array(w."logo", w."styling") AS "value" FROM "Workspace" w
    WHERE w."id" = ${storageId} OR w."legacyEnvironmentId" = ${storageId}
    UNION ALL
    SELECT s."styling" AS "value" FROM "Survey" s
    JOIN "Workspace" w ON w."id" = s."workspaceId"
    WHERE (w."id" = ${storageId} OR w."legacyEnvironmentId" = ${storageId}) AND s."styling"::TEXT LIKE ${pattern}
  `;
  const keys = new Set<string>();
  for (const { value } of rows) for (const key of publicStorageKeysIn(value)) keys.add(key);
  return keys;
};

/**
 * Of a kit being deleted, the images filed outside the kit (an upgraded kit's logo under its workspace)
 * that nothing else shows any more: no other kit of the organization, and not the workspace they are filed
 * under. Read in the delete's transaction; the files go after it commits (`deleteBrandKitFilesBestEffort`).
 */
export const selectUnreferencedLegacyKitKeys = async (
  db: TDb,
  {
    organizationId,
    brandKitId,
    kit,
  }: { organizationId: string; brandKitId: string; kit: TBrandKitImageFields }
): Promise<string[]> => {
  const legacy = [...brandKitImageKeys(kit)].filter((key) => storageIdOf(key) !== brandKitId);
  if (legacy.length === 0) return [];
  const storageIds = [...new Set(legacy.map(storageIdOf))];
  const referenced = await readKitReferencedKeys(db, {
    storageIds,
    organizationId,
    exceptBrandKitId: brandKitId,
  });
  // Sequential: inside the delete's transaction one query runs at a time.
  for (const storageId of storageIds) {
    for (const key of await readWorkspaceReferencedKeys(db, storageId)) referenced.add(key);
  }
  return legacy.filter((key) => !referenced.has(key));
};

/** Whether a storage id names a brand kit, so the storage route serves its public images. */
export const isBrandKitStorageId = async (storageId: string): Promise<boolean> =>
  (await prisma.brandKit.count({ where: { id: storageId } })) > 0;

/**
 * Whether a kit shows the public file `{storageId}/public/{fileName}`, for a storage id that no longer
 * names a workspace: the file was kept for the kit when its workspace was deleted.
 */
export const isBrandKitImageFile = async (storageId: string, fileName: string): Promise<boolean> =>
  (await readKitReferencedKeys(prisma, { storageIds: [storageId] })).has(`${storageId}/public/${fileName}`);

/**
 * Remove a deleted kit's images: everything under the kit, and the `legacyKeys` filed elsewhere that
 * nothing else shows (`selectUnreferencedLegacyKitKeys`). Best-effort and after the delete committed:
 * nothing points at them any more, so a storage failure leaves orphaned objects and is logged, never thrown.
 */
export const deleteBrandKitFilesBestEffort = async (
  brandKitId: string,
  legacyKeys: ReadonlyArray<string> = []
): Promise<void> => {
  try {
    const results = await Promise.all([
      deleteFilesByPrefix(`${brandKitId}/`),
      ...legacyKeys.map((key) => deleteFile(key)),
    ]);
    const failed = results.find((result) => !result.ok);
    if (failed && !failed.ok)
      logger.error({ error: failed.error, brandKitId }, "Could not delete a brand kit's images");
  } catch (error) {
    logger.error({ error, brandKitId }, "Could not delete a brand kit's images");
  }
};
