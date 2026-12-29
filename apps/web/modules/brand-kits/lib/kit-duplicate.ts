import "server-only";
import { createId } from "@paralleldrive/cuid2";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { prisma } from "@formbricks/database";
import { isUniqueConstraintError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { deleteFilesByPrefix, getFileStream, uploadFileStream } from "@formbricks/storage";
import { copyNamePrefix, nextCopyName } from "@/modules/ee/analysis/lib/copy-name";
import { BRAND_KIT_NAME_MAX_LENGTH, BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import { projectBrandKitsAfterCommit } from "./authorization";
import {
  BrandKitLimitReachedError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import type { TBrandKitLookWithCss } from "./kit-look";
import { brandKitImageKeys } from "./kit-storage";

/**
 * Duplicate a kit: a new kit named "Name (copy)" with the source's styling, logo, logo placement, images,
 * custom CSS, email style and availability. The copy is nobody's default and no survey uses it.
 *
 * A kit's images are filed under the kit (`{brandKitId}/public/…`) and deleted with it, so the copy can't
 * point at the source's files: they are copied under the new kit's id first, and the copy's URLs are
 * rewritten to them. Images filed elsewhere (an upgraded kit's logo under its workspace) stay shared; their
 * delete already keeps a file another kit still shows, and a file kept for the source after its workspace
 * was deleted (`BrandKitRetainedFile`) is kept for the copy too, so it stays served once the source is gone.
 * The email style's footer is the user's HTML and is copied as written. Same plan and limit rules as
 * `createBrandKit`.
 */
export const duplicateBrandKit = async ({
  organizationId,
  brandKitId,
  isMultipleKitsAllowed,
}: {
  organizationId: string;
  brandKitId: string;
  isMultipleKitsAllowed: boolean;
}): Promise<{ id: string }> => {
  const source = await prisma.brandKit.findFirst({
    where: { id: brandKitId, organizationId },
    select: {
      name: true,
      styling: true,
      logo: true,
      customCss: true,
      faviconUrl: true,
      linkPreviewImageUrl: true,
      logoPlacement: true,
      email: true,
      availability: true,
      workspaces: { select: { workspaceId: true } },
    },
  });
  if (!source) throw new BrandKitNotFoundError();

  const newId = createId();
  const imageKeys = [...brandKitImageKeys(source)];
  const ownKeys = imageKeys.filter((key) => key.startsWith(`${brandKitId}/`));
  const sharedKeys = imageKeys.filter((key) => !key.startsWith(`${brandKitId}/`));
  await copyKitFiles(ownKeys, brandKitId, newId);

  const sourcePath = `/storage/${brandKitId}/public/`;
  const copyPath = `/storage/${newId}/public/`;
  const rewrite = <T>(value: T): T =>
    value === null || value === undefined
      ? value
      : (JSON.parse(JSON.stringify(value).replaceAll(sourcePath, copyPath)) as T);
  // Of the email style only its own logo is an image (`brandKitImageKeys`); the rest stays as written.
  const email =
    typeof source.email === "object" &&
    source.email !== null &&
    !Array.isArray(source.email) &&
    "logo" in source.email
      ? { ...source.email, logo: rewrite(source.email.logo) }
      : source.email;

  try {
    await prisma.$transaction(async (tx) => {
      // Workspaces first, in id order, as a workspace delete locks them (FOR UPDATE) before it deletes the
      // kits it orphans and retains the files kits still show: those the copy links to, and those whose
      // storage folder (its id, or the environment id it was migrated from) holds a shared image, so the
      // retained files read below can't change under the copy. Key share only: a kit delete that moves
      // workspace defaults updates these rows and must not wait for this copy.
      const linkedIds = source.workspaces.map(({ workspaceId }) => workspaceId);
      const sharedStorageIds = [...new Set(sharedKeys.map((key) => key.slice(0, key.indexOf("/"))))];
      const workspaceIds = [...new Set([...linkedIds, ...sharedStorageIds])];
      if (workspaceIds.length > 0) {
        const legacyMatch =
          sharedStorageIds.length > 0
            ? Prisma.sql`OR "legacyEnvironmentId" IN (${Prisma.join(sharedStorageIds)})`
            : Prisma.empty;
        await tx.$queryRaw`
          SELECT "id" FROM "Workspace"
          WHERE "organizationId" = ${organizationId} AND ("id" IN (${Prisma.join(workspaceIds)}) ${legacyMatch})
          ORDER BY "id"
          FOR KEY SHARE
        `;
      }
      // Then the source, share-locked: a kit delete locks the kit before anything else, so it waits for
      // this copy, and the source's retained files read below are still there. A source deleted since the
      // read above is gone.
      const [lockedSource] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "BrandKit" WHERE "id" = ${brandKitId} AND "organizationId" = ${organizationId} FOR SHARE
      `;
      if (!lockedSource) throw new BrandKitNotFoundError();
      const [organization] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR NO KEY UPDATE
      `;
      if (!organization) throw new BrandKitNotFoundError();
      const count = await tx.brandKit.count({ where: { organizationId } });
      if (!isMultipleKitsAllowed && count > 0) throw new BrandKitsPlanRequiredError();
      if (count >= BRAND_KIT_ORGANIZATION_LIMIT) {
        throw new BrandKitLimitReachedError(count, BRAND_KIT_ORGANIZATION_LIMIT);
      }
      const taken = await tx.brandKit.findMany({
        where: {
          organizationId,
          name: { startsWith: copyNamePrefix(source.name, BRAND_KIT_NAME_MAX_LENGTH) },
        },
        select: { name: true },
      });
      await tx.brandKit.create({
        data: {
          id: newId,
          organizationId,
          name: nextCopyName(
            source.name,
            taken.map(({ name }) => name),
            BRAND_KIT_NAME_MAX_LENGTH
          ),
          styling: rewrite(source.styling as TBrandKitLookWithCss["styling"]) ?? Prisma.DbNull,
          logo: rewrite(source.logo as TBrandKitLookWithCss["logo"]) ?? Prisma.DbNull,
          customCss: (source.customCss as TBrandKitLookWithCss["customCss"]) ?? Prisma.DbNull,
          faviconUrl: rewrite(source.faviconUrl),
          linkPreviewImageUrl: rewrite(source.linkPreviewImageUrl),
          logoPlacement: source.logoPlacement,
          email: email ?? Prisma.DbNull,
          availability: source.availability,
          workspaces: {
            create: source.workspaces.map(({ workspaceId }) => ({ workspaceId })),
          },
        },
        select: { id: true },
      });
      if (sharedKeys.length > 0) {
        const retained = await tx.brandKitRetainedFile.findMany({
          where: { brandKitId, storageKey: { in: sharedKeys } },
          select: { storageKey: true },
        });
        if (retained.length > 0) {
          await tx.brandKitRetainedFile.createMany({
            data: retained.map(({ storageKey }) => ({ storageKey, brandKitId: newId })),
            skipDuplicates: true,
          });
        }
      }
    });
  } catch (error) {
    // The copied files belong to no kit now.
    if (ownKeys.length > 0) await deleteFilesByPrefix(`${newId}/`).catch(() => undefined);
    if (isUniqueConstraintError(error)) throw new BrandKitNameTakenError();
    throw error;
  }

  await projectBrandKitsAfterCommit([newId]);
  return { id: newId };
};

/** Copy each `{sourceId}/public/{file}` to `{targetId}/public/{file}`; a failed copy fails the duplicate. */
const copyKitFiles = async (keys: ReadonlyArray<string>, sourceId: string, targetId: string) => {
  try {
    for (const key of keys) {
      const file = await getFileStream(key);
      if (!file.ok) throw new Error(`Could not read brand kit image ${key}: ${file.error.code}`);
      const uploaded = await uploadFileStream(
        `${targetId}${key.slice(sourceId.length)}`,
        Readable.fromWeb(file.data.body as NodeReadableStream<Uint8Array>),
        { contentType: file.data.contentType }
      );
      if (!uploaded.ok) throw new Error(`Could not copy brand kit image ${key}: ${uploaded.error.code}`);
    }
  } catch (error) {
    if (keys.length > 0) await deleteFilesByPrefix(`${targetId}/`).catch(() => undefined);
    throw error;
  }
};
