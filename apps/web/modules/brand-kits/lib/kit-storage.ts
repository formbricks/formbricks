import "server-only";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { deleteFile, deleteFilesByPrefix, getFileStream, uploadFileStream } from "@formbricks/storage";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import { loggableError } from "@/lib/utils/loggable-error";
import { parseStorageFileUrl } from "@/modules/storage/utils";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import type { TBrandKitImageField } from "./kit-errors";

/**
 * A brand kit's images (logo, favicon, link preview image, background) are filed under the kit,
 * `{brandKitId}/public/…` (Decision 4: "their images go with the kit"), not under a workspace: deleting a
 * workspace leaves them, deleting the kit removes them. Kits upgraded from a workspace keep their logo
 * where it was uploaded, under that workspace (or the environment it was migrated from). Those files are
 * kept when the workspace is deleted while a kit still shows them (recorded in `BrandKitRetainedFile`),
 * served to that kit, and deleted with the kit once nothing else shows them. A save that adds such a
 * reference locks the workspace's row first (`lockKitImageWorkspaces`), so it serializes with the
 * workspace's deletion.
 */

type TDb = Prisma.TransactionClient | typeof prisma;

/** The image fields of a kit, as stored. Of the email style (`email`), only its own logo is an image. */
export type TBrandKitImageFields = Readonly<{
  logo: unknown;
  faviconUrl: string | null;
  linkPreviewImageUrl: string | null;
  styling: unknown;
  email: unknown;
}>;

/** The URL of an email style's own logo (`{ logo: { type: "custom", url } }`); `null` for any other. */
const emailLogoUrlOf = (email: unknown): string | null => {
  if (typeof email !== "object" || email === null) return null;
  const logo = (email as { logo?: unknown }).logo;
  if (typeof logo !== "object" || logo === null) return null;
  const { type, url } = logo as { type?: unknown; url?: unknown };
  return type === "custom" && typeof url === "string" ? url : null;
};

/** The part of an image field that can name a file: the email style's logo URL, any other field whole. */
const imageValueOf = (field: TBrandKitImageField, value: unknown): unknown =>
  field === "email" ? emailLogoUrlOf(value) : value;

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
  "email",
];

/**
 * The storage folders other than the kit's own that the image fields of a save name, sorted: the
 * workspaces (or environments they were migrated from) whose rows the save locks before it writes
 * (`lockKitImageWorkspaces`).
 */
export const kitImageStorageIds = (brandKitId: string, update: Partial<TBrandKitImageFields>): string[] => {
  const ids = new Set<string>();
  for (const field of IMAGE_FIELDS) {
    for (const url of stringsIn(imageValueOf(field, update[field]))) {
      const storageId = parseStorageFileUrl(url)?.storageId;
      if (storageId && storageId !== brandKitId) ids.add(storageId);
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
};

/**
 * Locks the rows of the organization's workspaces filed under `storageIds` (by id, or the environment id
 * a workspace was migrated from) FOR KEY SHARE, in id order, and answers the storage ids that name one.
 * Workspace deletion locks its row FOR UPDATE before it reads which files kits show, so a save holding
 * this lock commits first (and its file is kept), or waits and then finds the workspace gone. Taken before
 * the kit row, in the order workspace deletion takes them.
 */
export const lockKitImageWorkspaces = async (
  db: Prisma.TransactionClient,
  organizationId: string,
  storageIds: ReadonlyArray<string>
): Promise<Set<string>> => {
  if (storageIds.length === 0) return new Set();
  const rows = await db.$queryRaw<{ id: string; legacyEnvironmentId: string | null }[]>`
    SELECT "id", "legacyEnvironmentId" FROM "Workspace"
    WHERE "organizationId" = ${organizationId}
      AND ("id" = ANY(${storageIds}::TEXT[]) OR "legacyEnvironmentId" = ANY(${storageIds}::TEXT[]))
    ORDER BY "id"
    FOR KEY SHARE
  `;
  return new Set(
    rows.flatMap(({ id, legacyEnvironmentId }) => [id, ...(legacyEnvironmentId ? [legacyEnvironmentId] : [])])
  );
};

/**
 * The first image field of a save that names a stored file the kit can't show: a private file, or a
 * public one outside the kit's own folder (`/storage/{brandKitId}/public/…`) and outside the
 * organization's workspaces the save locked (`lockedStorageIds`), that the kit does not already show.
 * `null` when the save is fine: http(s) URLs, removals, the kit's own uploads, files of a locked workspace
 * of its organization, and images it already shows (an upgraded kit's logo under a deleted workspace).
 */
export const findUnplaceableKitImageField = (
  brandKitId: string,
  stored: TBrandKitImageFields,
  update: Partial<TBrandKitImageFields>,
  lockedStorageIds: ReadonlySet<string>
): TBrandKitImageField | null => {
  const shown = brandKitImageKeys(stored);
  const isPlaceable = (url: string): boolean => {
    const parsed = parseStorageFileUrl(url);
    if (!parsed) return true;
    const key = publicStorageKeyOf(url);
    if (key === null) return false;
    return parsed.storageId === brandKitId || lockedStorageIds.has(parsed.storageId) || shown.has(key);
  };
  return (
    IMAGE_FIELDS.find(
      (field) =>
        update[field] !== undefined && !stringsIn(imageValueOf(field, update[field])).every(isPlaceable)
    ) ?? null
  );
};

/**
 * Every public storage file a kit shows: its logo, favicon, link preview image, styling (background) and
 * email logo.
 */
export const brandKitImageKeys = (kit: TBrandKitImageFields): Set<string> =>
  publicStorageKeysIn([
    kit.logo,
    kit.faviconUrl,
    kit.linkPreviewImageUrl,
    kit.styling,
    emailLogoUrlOf(kit.email),
  ]);

const storageIdOf = (key: string): string => key.slice(0, key.indexOf("/"));

const storagePatterns = (storageIds: ReadonlyArray<string>): string[] =>
  storageIds.map((id) => `%/storage/${id}/public/%`);

type TStorageScope = { storageIds: ReadonlyArray<string>; organizationId: string };

/**
 * The keys under `storageIds` that the organization's kits still show, each with the kits that show it,
 * read from the kits whose image fields mention one of those storage folders (kits never show another
 * organization's files), leaving out `exceptBrandKitId`. Bounded by the organization's kits
 * (`BRAND_KIT_ORGANIZATION_LIMIT`), read through its `organizationId` index.
 */
const readKitReferences = async (
  db: TDb,
  { storageIds, organizationId, exceptBrandKitId }: TStorageScope & { exceptBrandKitId?: string }
): Promise<Map<string, string[]>> => {
  const references = new Map<string, string[]>();
  if (storageIds.length === 0) return references;
  const kits = await db.$queryRaw<(TBrandKitImageFields & { id: string })[]>`
    SELECT "id", "logo", "faviconUrl", "linkPreviewImageUrl", "styling", "email" FROM "BrandKit"
    WHERE "organizationId" = ${organizationId}
      AND "id" <> ${exceptBrandKitId ?? ""}
      AND concat_ws(
        ' ', "logo"::TEXT, "faviconUrl", "linkPreviewImageUrl", "styling"::TEXT, "email"->'logo'->>'url'
      ) LIKE ANY(${storagePatterns(storageIds)}::TEXT[])
  `;
  const wanted = new Set(storageIds);
  for (const kit of kits) {
    for (const key of brandKitImageKeys(kit)) {
      if (wanted.has(storageIdOf(key))) references.set(key, [...(references.get(key) ?? []), kit.id]);
    }
  }
  return references;
};

/** The keys under `storageIds` that the organization's kits still show (`readKitReferences`). */
export const readKitReferencedKeys = async (
  db: TDb,
  scope: TStorageScope & { exceptBrandKitId?: string }
): Promise<Set<string>> => new Set((await readKitReferences(db, scope)).keys());

/**
 * The files under a deleted workspace's storage folders (`storageIds`: its id and the environment id it
 * was migrated from) that the organization's kits still show, so the deletion keeps them. Each is
 * recorded with the kits that show it (`BrandKitRetainedFile`), in the deletion's transaction, so the
 * storage route serves it by key once no workspace answers for the folder (`isBrandKitImageFile`).
 */
export const retainKitReferencedFiles = async (
  db: Prisma.TransactionClient,
  scope: TStorageScope
): Promise<Set<string>> => {
  const references = await readKitReferences(db, scope);
  const data = [...references].flatMap(([storageKey, brandKitIds]) =>
    brandKitIds.map((brandKitId) => ({ storageKey, brandKitId }))
  );
  if (data.length > 0) await db.brandKitRetainedFile.createMany({ data, skipDuplicates: true });
  return new Set(references.keys());
};

/**
 * The keys under the storage folders `storageIds` (a workspace's id, or the environment id it was
 * migrated from) that the organization's workspaces and surveys still show: the legacy logo and theme
 * columns of the workspace filed there, which the previous release still reads, and the styling of every
 * survey of the organization. A survey copied into another workspace keeps its styling unchanged, so its
 * background can name the source workspace's file. One organization-scoped read: the organization's
 * workspaces by their `organizationId` index, their surveys by the `workspaceId` index.
 */
const readWorkspaceReferencedKeys = async (db: TDb, scope: TStorageScope): Promise<Set<string>> => {
  const { storageIds, organizationId } = scope;
  const rows = await db.$queryRaw<{ value: unknown }[]>`
    SELECT jsonb_build_array(w."logo", w."styling") AS "value" FROM "Workspace" w
    WHERE w."organizationId" = ${organizationId}
      AND (w."id" = ANY(${storageIds}::TEXT[]) OR w."legacyEnvironmentId" = ANY(${storageIds}::TEXT[]))
    UNION ALL
    SELECT s."styling" AS "value" FROM "Survey" s
    JOIN "Workspace" w ON w."id" = s."workspaceId"
    WHERE w."organizationId" = ${organizationId}
      AND s."styling"::TEXT LIKE ANY(${storagePatterns(storageIds)}::TEXT[])
  `;
  const keys = new Set<string>();
  for (const { value } of rows) for (const key of publicStorageKeysIn(value)) keys.add(key);
  return keys;
};

/**
 * Of a kit being deleted, the images filed outside the kit (an upgraded kit's logo under its workspace)
 * that nothing else shows any more: no other kit of the organization, not the workspace they are filed
 * under, and no survey of the organization. Read in the delete's transaction; the files go after it
 * commits (`deleteBrandKitFilesBestEffort`).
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
  const scope = { storageIds: [...new Set(legacy.map(storageIdOf))], organizationId };
  // Sequential: inside the delete's transaction one query runs at a time.
  const referenced = await readKitReferencedKeys(db, { ...scope, exceptBrandKitId: brandKitId });
  for (const key of await readWorkspaceReferencedKeys(db, scope)) referenced.add(key);
  return legacy.filter((key) => !referenced.has(key));
};

/**
 * A survey that takes on a kit's look copies the kit's styling, background image included, into its own
 * styling (`/storage/{kitId}/public/…`), and keeps it after it moves to another kit. The storage route
 * serves a kit's folder only while the kit exists, and deleting a kit removes its folder, so before the
 * kit goes each such survey gets its own copy of the files, filed under its workspace (deleted with it),
 * and its styling is pointed at them. Run in the delete's transaction, after the kit row is deleted: a
 * copy that fails fails the delete, and the copies of a rolled-back delete are harmless extra files.
 */
export const moveKitFilesToSurveys = async (
  db: Prisma.TransactionClient,
  { organizationId, brandKitId }: { organizationId: string; brandKitId: string }
): Promise<void> => {
  const kitPath = `/storage/${brandKitId}/public/`;
  // The LIKE leaves out surveys without styling, so every row's styling is set.
  const surveys = await db.$queryRaw<{ id: string; workspaceId: string; styling: TSurveyStyling }[]>`
    SELECT s."id", s."workspaceId", s."styling" FROM "Survey" s
    JOIN "Workspace" w ON w."id" = s."workspaceId"
    WHERE w."organizationId" = ${organizationId}
      AND s."styling"::TEXT LIKE ${`%${kitPath}%`}
  `;
  for (const { id, workspaceId, styling } of surveys) {
    const keys = [...publicStorageKeysIn(styling)].filter((key) => storageIdOf(key) === brandKitId);
    for (const key of keys) await copyStorageFile(key, `${workspaceId}${key.slice(brandKitId.length)}`);
    // Only storage paths inside strings change, so the rewritten value keeps the styling's shape.
    const rewritten = JSON.parse(
      JSON.stringify(styling).replaceAll(kitPath, `/storage/${workspaceId}/public/`)
    ) as TSurveyStyling;
    await db.survey.update({ where: { id }, data: { styling: rewritten } });
  }
};

const copyStorageFile = async (sourceKey: string, targetKey: string): Promise<void> => {
  const file = await getFileStream(sourceKey);
  if (!file.ok) throw new Error(`Could not read brand kit image ${sourceKey}: ${file.error.code}`);
  const uploaded = await uploadFileStream(
    targetKey,
    Readable.fromWeb(file.data.body as NodeReadableStream<Uint8Array>),
    { contentType: file.data.contentType }
  );
  if (!uploaded.ok) throw new Error(`Could not copy brand kit image ${sourceKey}: ${uploaded.error.code}`);
};

/** Whether a storage id names a brand kit, so the storage route serves its public images. */
export const isBrandKitStorageId = async (storageId: string): Promise<boolean> =>
  (await prisma.brandKit.count({ where: { id: storageId } })) > 0;

/**
 * Whether a kit shows the public file `{storageId}/public/{fileName}`, for a storage id that no longer
 * names a workspace: the file was kept for the kit when its workspace was deleted
 * (`retainKitReferencedFiles`). Read by the file's key (the primary key's prefix), then checked against
 * the image fields of the kits it was kept for, which a later save may have changed. At most one
 * organization's kits keep a file.
 */
export const isBrandKitImageFile = async (storageId: string, fileName: string): Promise<boolean> => {
  const storageKey = `${storageId}/public/${fileName}`;
  const retained = await prisma.brandKitRetainedFile.findMany({
    where: { storageKey },
    select: {
      brandKit: {
        select: { logo: true, faviconUrl: true, linkPreviewImageUrl: true, styling: true, email: true },
      },
    },
    take: BRAND_KIT_ORGANIZATION_LIMIT,
  });
  return retained.some(({ brandKit }) => brandKitImageKeys(brandKit).has(storageKey));
};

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
    logger.error({ err: loggableError(error), brandKitId }, "Could not delete a brand kit's images");
  }
};
