import "server-only";
import { prisma } from "@formbricks/database";
import type {
  TContactDirectory,
  TContactDirectoryList,
  TContactDirectoryMatchingKey,
  TContactDirectoryWorkspaceRef,
} from "../types";
import { CONTACT_DIRECTORY_SHARED_MIN_WORKSPACES, getDefaultAttributeKeys } from "./constants";
import {
  type TDirectorySave,
  assertDirectoryNameFree,
  lockDirectoryNames,
  normalizeName,
  runDirectoryTransaction,
  saveContactDirectory,
} from "./directory-save";
import { addWorkspacesToDirectory, lockWorkspaces } from "./directory-workspaces";

export type { TDirectorySave } from "./directory-save";

type TDirectoryRow = {
  id: string;
  organizationId: string;
  name: string;
  matchingKey: TContactDirectoryMatchingKey;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
};

const DIRECTORY_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  matchingKey: true,
  isArchived: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Contacts per directory, one grouped count over the indexed `Contact.directoryId` (to check at production
 * size, where a directory can hold millions).
 */
const countContacts = async (directoryIds: string[]): Promise<Map<string, number>> => {
  if (directoryIds.length === 0) return new Map();
  const groups = await prisma.contact.groupBy({
    by: ["directoryId"],
    where: { directoryId: { in: directoryIds } },
    _count: { _all: true },
  });
  return new Map(
    groups.flatMap((row) => (row.directoryId ? [[row.directoryId, row._count._all] as const] : []))
  );
};

const toContactDirectory = (
  directory: TDirectoryRow,
  workspaces: TContactDirectoryWorkspaceRef[],
  contactCount: number
): TContactDirectory => ({
  id: directory.id,
  organizationId: directory.organizationId,
  name: directory.name,
  matchingKey: directory.matchingKey,
  isArchived: directory.isArchived,
  workspaces,
  contactCount,
  createdAt: directory.createdAt.toISOString(),
  updatedAt: directory.updatedAt.toISOString(),
});

/**
 * Every directory of the organization, archived ones included (the list hides them unless asked), and
 * every workspace with the directory it uses.
 */
export const listContactDirectories = async (organizationId: string): Promise<TContactDirectoryList> => {
  const [directories, workspaces] = await Promise.all([
    prisma.contactDirectory.findMany({
      where: { organizationId },
      select: DIRECTORY_SELECT,
      orderBy: { createdAt: "asc" },
    }),
    prisma.workspace.findMany({
      where: { organizationId },
      select: { id: true, name: true, contactDirectoryId: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const contacts = await countContacts(directories.map(({ id }) => id));

  return {
    directories: directories.map((directory) =>
      toContactDirectory(
        directory,
        workspaces
          .filter((workspace) => workspace.contactDirectoryId === directory.id)
          .map(({ id, name }) => ({ id, name })),
        contacts.get(directory.id) ?? 0
      )
    ),
    workspaces: workspaces.map(({ id, name, contactDirectoryId }) => ({
      id,
      name,
      directoryId: contactDirectoryId,
    })),
  };
};

/** Where a page of `listContactDirectoriesPage` starts: after the directory with this position. */
export type TContactDirectoryPageCursor = { createdAt: Date; id: string };

/**
 * One page of the organization's directories, archived ones included, oldest first (`createdAt`, then
 * `id`), each with its workspaces and contact count. Reads `limit + 1` directories so the caller can tell
 * whether more follow; the workspaces and counts are read for that page only, in two queries.
 */
export const listContactDirectoriesPage = async ({
  organizationId,
  limit,
  after,
}: {
  organizationId: string;
  limit: number;
  after: TContactDirectoryPageCursor | null;
}): Promise<TContactDirectory[]> => {
  const directories = await prisma.contactDirectory.findMany({
    where: {
      organizationId,
      ...(after
        ? {
            OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } },
            ],
          }
        : {}),
    },
    select: DIRECTORY_SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit + 1,
  });
  if (directories.length === 0) return [];

  const directoryIds = directories.map(({ id }) => id);
  const [workspaces, contacts] = await Promise.all([
    prisma.workspace.findMany({
      where: { organizationId, contactDirectoryId: { in: directoryIds } },
      select: { id: true, name: true, contactDirectoryId: true },
      orderBy: { name: "asc" },
    }),
    countContacts(directoryIds),
  ]);

  const workspacesByDirectory = Map.groupBy(workspaces, ({ contactDirectoryId }) => contactDirectoryId);
  return directories.map((directory) =>
    toContactDirectory(
      directory,
      (workspacesByDirectory.get(directory.id) ?? []).map(({ id, name }) => ({ id, name })),
      contacts.get(directory.id) ?? 0
    )
  );
};

/** One directory of the organization, or null when the organization has no such directory. */
export const getContactDirectory = async (
  organizationId: string,
  directoryId: string
): Promise<TContactDirectory | null> => {
  const directory = await prisma.contactDirectory.findFirst({
    where: { id: directoryId, organizationId },
    select: DIRECTORY_SELECT,
  });
  if (!directory) return null;

  const [workspaces, contacts] = await Promise.all([
    prisma.workspace.findMany({
      where: { contactDirectoryId: directory.id },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    countContacts([directory.id]),
  ]);

  return toContactDirectory(
    directory,
    workspaces.map(({ id, name }) => ({ id, name })),
    contacts.get(directory.id) ?? 0
  );
};

/** The organization a directory belongs to, so a route can authorize against it. */
export const getContactDirectoryOrganizationId = async (directoryId: string): Promise<string | null> => {
  const directory = await prisma.contactDirectory.findUnique({
    where: { id: directoryId },
    select: { organizationId: true },
  });
  return directory?.organizationId ?? null;
};

/**
 * Creates a directory with its default keys (spec decision 25) and adds the picked workspaces to it, all in
 * one transaction. Each must have no directory (decision 3). The app's route asks for at least one
 * workspace; v3 may create a directory with none, as an active directory may be left with none (ADR 0064).
 */
export const createContactDirectory = async ({
  organizationId,
  name,
  matchingKey,
  workspaceIds,
}: {
  organizationId: string;
  name: string;
  matchingKey: TContactDirectoryMatchingKey;
  workspaceIds: string[];
}): Promise<{ id: string }> => {
  const directoryName = normalizeName(name);

  return runDirectoryTransaction(async (tx) => {
    await lockDirectoryNames(tx, organizationId);
    await assertDirectoryNameFree(tx, organizationId, directoryName);
    const directory = await tx.contactDirectory.create({
      data: { organizationId, name: directoryName, matchingKey },
      select: { id: true },
    });
    await tx.contactAttributeKey.createMany({
      data: getDefaultAttributeKeys().map((key) => ({
        ...key,
        type: "default" as const,
        directoryId: directory.id,
      })),
    });
    // The new directory's row is uncommitted, so no other save can reach it before this one ends.
    const locked = await lockWorkspaces(tx, organizationId, workspaceIds);
    await addWorkspacesToDirectory(tx, { organizationId, directoryId: directory.id, workspaceIds, locked });
    return directory;
  });
};

/**
 * Renames a directory, sets its workspaces and archives or unarchives it. `workspaceIds` is the full list:
 * a workspace left out is removed, which only clears its `contactDirectoryId` (decision 1, ADR 0063). Its
 * contacts, keys, segments and its surveys' segments all stay, so adding it back restores everything. A
 * workspace added must have no directory (decision 3). `pauseSurveysInWorkspaceIds` names removed
 * workspaces whose targeted surveys are paused in the same transaction; any other id there is ignored.
 * Returns the directory before and after, read under its lock, for the audit log.
 *
 * `expectedUpdatedAt` (ADR 0035) is checked under the directory's lock: a directory whose `updatedAt`
 * differs throws {@link ContactDirectoryChangedError} before anything is written. Every save that changes
 * the directory moves its `updatedAt`, a change of its workspaces included, since they are part of the
 * resource; a save that changes nothing leaves it.
 */
export const updateContactDirectory = async ({
  organizationId,
  directoryId,
  name,
  workspaceIds,
  isArchived,
  pauseSurveysInWorkspaceIds,
  expectedUpdatedAt,
}: {
  organizationId: string;
  directoryId: string;
  name?: string;
  workspaceIds?: string[];
  isArchived?: boolean;
  pauseSurveysInWorkspaceIds?: string[];
  expectedUpdatedAt?: Date;
}): Promise<TDirectorySave> =>
  saveContactDirectory({
    organizationId,
    directoryId,
    name,
    nextWorkspaceIds: (currentIds) => workspaceIds ?? currentIds,
    isArchived,
    pauseSurveysInWorkspaceIds,
    expectedUpdatedAt,
  });

/** The directory a CSV upload in this workspace writes to, with the workspaces that share it, by name. */
export const getContactDirectoryUploadDestination = async (
  workspaceId: string
): Promise<{ name: string; workspaceNames: string[] } | null> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      contactDirectory: {
        select: { name: true, workspaces: { select: { name: true }, orderBy: { name: "asc" } } },
      },
    },
  });
  const directory = workspace?.contactDirectory;
  if (!directory) return null;
  return { name: directory.name, workspaceNames: directory.workspaces.map(({ name }) => name) };
};

/** The name of the workspace's directory when other workspaces share it, for the Contacts page line. */
export const getSharedContactDirectoryName = async (workspaceId: string): Promise<string | null> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      contactDirectory: { select: { name: true, _count: { select: { workspaces: true } } } },
    },
  });
  const directory = workspace?.contactDirectory;
  if (!directory || directory._count.workspaces < CONTACT_DIRECTORY_SHARED_MIN_WORKSPACES) return null;
  return directory.name;
};
