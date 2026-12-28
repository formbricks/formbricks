import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { type ContactAttributeKeySelect, Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TContactAttributeDataType, TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { formatSnakeCaseToTitleCase } from "@formbricks/types/safe-identifier";
import {
  whereAttributeKeysOfDirectory,
  whereAttributeKeysOfWorkspace,
} from "@/lib/contacts/attribute-key-scope";
import {
  type TAttributeKeySegmentUse,
  findSegmentsUsingAttributeKey,
} from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { countDirectoryAttributeKeysForCap } from "./attribute-key-cap";
import {
  getReservedFutureDefaultAttributeKeyIssue,
  isReservedFutureDefaultAttributeKey,
} from "./attribute-key-policy";
import { ContactDirectoryMissingError, withWorkspaceDirectory } from "./contact-directory";

/** The columns of `TContactAttributeKey`. A key's `directoryId` stays out of every read that uses it. */
export const selectContactAttributeKey = {
  id: true,
  createdAt: true,
  updatedAt: true,
  isUnique: true,
  key: true,
  name: true,
  description: true,
  type: true,
  dataType: true,
} satisfies ContactAttributeKeySelect;

/**
 * A key belongs to a contact directory, and its own `workspaceId` only records where it was created: it
 * is null for a directory's default keys and for keys whose workspace was deleted. A read made through a
 * workspace reports that workspace, so `TContactAttributeKey` and the API responses keep their shape.
 * Unlike a contact (`withCreatingOrCallerWorkspace`), a key always reports the caller's workspace.
 */
export const withCallerWorkspace = <T extends object>(
  key: T,
  workspaceId: string
): T & { workspaceId: string } => ({
  ...key,
  workspaceId,
});

/** Every key of the workspace's contact directory, whichever workspace created it. */
export const getContactAttributeKeys = reactCache(
  async (workspaceId: string): Promise<TContactAttributeKey[]> => {
    const keys = await prisma.contactAttributeKey.findMany({
      where: whereAttributeKeysOfWorkspace(workspaceId),
      select: selectContactAttributeKey,
    });
    return keys.map((key) => withCallerWorkspace(key, workspaceId));
  }
);

export type TDirectoryAttributeKey = Pick<TContactAttributeKey, "id" | "key" | "dataType">;

/**
 * Every key of a contact directory, for the contact write paths. Unlike `getContactAttributeKeys`, it
 * keeps keys with no origin workspace (a directory's default keys, or keys whose workspace was deleted).
 */
export const getContactAttributeKeysOfDirectory = reactCache(
  async (directoryId: string): Promise<TDirectoryAttributeKey[]> =>
    prisma.contactAttributeKey.findMany({
      where: whereAttributeKeysOfDirectory(directoryId),
      select: { id: true, key: true, dataType: true },
    })
);

/** A key of the workspace's contact directory, or null when the id names no key there. */
export const getContactAttributeKeyById = async (
  id: string,
  workspaceId: string
): Promise<Pick<TContactAttributeKey, "id" | "workspaceId" | "type" | "name" | "description"> | null> => {
  const key = await prisma.contactAttributeKey.findFirst({
    where: { id, ...whereAttributeKeysOfWorkspace(workspaceId) },
    select: { id: true, type: true, name: true, description: true },
  });

  return key ? withCallerWorkspace(key, workspaceId) : null;
};

/**
 * The directory already has a key with this `key`. An `InvalidInputError` with the message the app has
 * always answered, so callers that map every invalid input keep doing so; the v3 API answers it 409.
 */
export class ContactAttributeKeyTakenError extends InvalidInputError {
  constructor(readonly key: string) {
    super("Attribute key already exists");
  }
}

/** The directory holds `max` keys already, so a create would pass the cap. */
export class ContactAttributeKeyLimitError extends Error {
  constructor(readonly max: number) {
    super(`A contact directory can have at most ${max} attribute keys`);
    this.name = "ContactAttributeKeyLimitError";
  }
}

/** A write's `expectedUpdatedAt` no longer holds: the key changed since the caller read it. */
export class ContactAttributeKeyStaleError extends Error {
  constructor(readonly currentUpdatedAt: Date) {
    super("The contact attribute key changed since it was read");
    this.name = "ContactAttributeKeyStaleError";
  }
}

/**
 * ENG-7746: a key segment filters use can't be deleted: every segment naming it, a survey's own targeting
 * included, would silently match differently. Names the shared segments; counts the private ones.
 */
export class ContactAttributeKeyInUseError extends Error {
  constructor(readonly use: TAttributeKeySegmentUse) {
    super(describeAttributeKeyUse(use));
    this.name = "ContactAttributeKeyInUseError";
  }
}

const describeAttributeKeyUse = ({
  segments,
  segmentCount,
  surveyTargetingCount,
}: TAttributeKeySegmentUse) => {
  const parts: string[] = [];
  if (segmentCount > 0) {
    const named = segments.map(({ title }) => `"${title}"`).join(", ");
    const more = segmentCount > segments.length ? ` and ${segmentCount - segments.length} more` : "";
    parts.push(`the segment${segmentCount === 1 ? "" : "s"} ${named}${more}`);
  }
  if (surveyTargetingCount > 0) {
    parts.push(`the targeting of ${surveyTargetingCount} survey${surveyTargetingCount === 1 ? "" : "s"}`);
  }
  return `This attribute key is used by ${parts.join(" and ")}, so it was not deleted. Remove it from their filters first.`;
};

export const createContactAttributeKey = async (
  data: {
    workspaceId: string;
    key: string;
    name?: string;
    description?: string | null;
    dataType?: TContactAttributeDataType;
  },
  /**
   * `expectedDirectoryId`: the directory the caller authorized, which the workspace must still use.
   * `maxKeys`: the directory's key cap, counted in the write's transaction.
   */
  { expectedDirectoryId, maxKeys }: { expectedDirectoryId?: string; maxKeys?: number } = {}
): Promise<TContactAttributeKey> => {
  if (isReservedFutureDefaultAttributeKey(data.key)) {
    throw new InvalidInputError(getReservedFutureDefaultAttributeKeyIssue([data.key]));
  }

  try {
    // Under the workspace's lock: a workspace with no directory, or one just removed from it, creates nothing.
    const contactAttributeKey = await withWorkspaceDirectory(
      data.workspaceId,
      async (tx, directory) => {
        if (maxKeys !== undefined) {
          const count = await countDirectoryAttributeKeysForCap(tx, directory.id);
          if (count >= maxKeys) throw new ContactAttributeKeyLimitError(maxKeys);
        }
        return tx.contactAttributeKey.create({
          data: {
            key: data.key,
            name: data.name ?? formatSnakeCaseToTitleCase(data.key),
            description: data.description ?? null,
            directoryId: directory.id,
            workspaceId: data.workspaceId,
            type: "custom",
            ...(data.dataType && { dataType: data.dataType }),
          },
          select: selectContactAttributeKey,
        });
      },
      { expectedDirectoryId }
    );

    return withCallerWorkspace(contactAttributeKey, data.workspaceId);
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === PrismaErrorType.UniqueConstraintViolation) {
        throw new ContactAttributeKeyTakenError(data.key);
      }
    }
    throw error;
  }
};

/** The key a write holds locked. */
type TLockedKey = { key: string; type: string; updatedAt: Date; directoryId: string };

/**
 * Runs `write` on a custom key of the workspace's contact directory, in one transaction with the check and
 * under the workspace's lock (`withWorkspaceDirectory`), so a directory removal can't land in between. The
 * key row is locked before the checks. Metadata edits can run alongside foreign-key references.
 * Deletes take the stronger lock before checking uses so new references wait.
 * `ResourceNotFoundError` for any other key; `OperationNotAllowedError` for a default key;
 * `ContactAttributeKeyStaleError` when `expectedUpdatedAt` no longer holds.
 */
const writeCustomKeyOfWorkspace = <T>(
  id: string,
  workspaceId: string,
  verb: "update" | "delete",
  write: (tx: Prisma.TransactionClient, key: TLockedKey) => Promise<T>,
  { expectedDirectoryId, expectedUpdatedAt }: TKeyWriteOptions = {}
): Promise<T> =>
  withWorkspaceDirectory(
    workspaceId,
    async (tx, directory) => {
      const lock = verb === "delete" ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR NO KEY UPDATE`;
      const [existingKey] = await tx.$queryRaw<Omit<TLockedKey, "directoryId">[]>`
        SELECT "key", "type"::text AS "type", "updated_at" AS "updatedAt"
        FROM "ContactAttributeKey"
        WHERE "id" = ${id} AND "directoryId" = ${directory.id}
        ${lock}`;
      if (!existingKey) throw new ResourceNotFoundError("contactAttributeKey", id);
      if (existingKey.type === "default") {
        throw new OperationNotAllowedError(`Cannot ${verb} default contact attribute key`);
      }
      if (expectedUpdatedAt && existingKey.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ContactAttributeKeyStaleError(existingKey.updatedAt);
      }
      return write(tx, { ...existingKey, directoryId: directory.id });
    },
    { expectedDirectoryId }
  ).catch((error: unknown) => {
    // A workspace with no directory (or no longer the expected one) reaches no key.
    if (error instanceof ContactDirectoryMissingError)
      throw new ResourceNotFoundError("contactAttributeKey", id);
    throw error;
  });

type TKeyWriteOptions = {
  /** The directory the caller authorized, which the workspace must still use. */
  expectedDirectoryId?: string;
  /** The `updatedAt` the caller read (ADR 0035); the write lands only while it is still stored. */
  expectedUpdatedAt?: Date;
};

/**
 * Updates a key of the workspace's contact directory and returns it as it was and as saved, both read under
 * the key's lock, so an audit's `before` is the row this write changed (ENG-7746).
 * `ResourceNotFoundError` for any other key.
 */
export const updateContactAttributeKeyReturningBefore = async (
  id: string,
  workspaceId: string,
  data: {
    name?: string;
    description?: string | null;
  },
  options: TKeyWriteOptions = {}
): Promise<{ before: TContactAttributeKey; after: TContactAttributeKey }> => {
  const { before, after } = await writeCustomKeyOfWorkspace(
    id,
    workspaceId,
    "update",
    async (tx) => ({
      before: await tx.contactAttributeKey.findUniqueOrThrow({
        where: { id },
        select: selectContactAttributeKey,
      }),
      after: await tx.contactAttributeKey.update({
        where: { id },
        data: { name: data.name, description: data.description },
        select: selectContactAttributeKey,
      }),
    }),
    options
  );

  return { before: withCallerWorkspace(before, workspaceId), after: withCallerWorkspace(after, workspaceId) };
};

/** Updates a key of the workspace's contact directory; `ResourceNotFoundError` for any other key. */
export const updateContactAttributeKey = async (
  id: string,
  workspaceId: string,
  data: {
    name?: string;
    description?: string | null;
  },
  options: TKeyWriteOptions = {}
): Promise<TContactAttributeKey> =>
  (await updateContactAttributeKeyReturningBefore(id, workspaceId, data, options)).after;

/**
 * Deletes a key of the workspace's contact directory; `ResourceNotFoundError` for any other key, and
 * (ENG-7746) `ContactAttributeKeyInUseError` while a segment of the directory names it in its filters,
 * checked under the key's lock (`attribute-key-use.ts`).
 */
export const deleteContactAttributeKey = async (
  id: string,
  workspaceId: string,
  options: Pick<TKeyWriteOptions, "expectedDirectoryId"> = {}
): Promise<TContactAttributeKey> => {
  const deletedKey = await writeCustomKeyOfWorkspace(
    id,
    workspaceId,
    "delete",
    async (tx, key) => {
      const use = await findSegmentsUsingAttributeKey(tx, key.directoryId, key.key);
      if (use) throw new ContactAttributeKeyInUseError(use);
      return tx.contactAttributeKey.delete({ where: { id }, select: selectContactAttributeKey });
    },
    options
  );

  return withCallerWorkspace(deletedKey, workspaceId);
};
