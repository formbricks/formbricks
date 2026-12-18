import "server-only";
import { prisma } from "@formbricks/database";
import { isUniqueConstraintError, retryOnTransactionConflict } from "@formbricks/database/errors";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryChangedError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNameTakenError,
  ContactDirectoryNotFoundError,
} from "./directory-errors";
import {
  type TClient,
  addWorkspacesToDirectory,
  getTargetedSurveysWhere,
  lockWorkspaces,
} from "./directory-workspaces";

/**
 * Internal to the contact directory service (`directory-service.ts`, `directory-workspace-links.ts`): the
 * one directory save and the name locks it shares with a create. Everything else changes a directory
 * through those modules' wrappers (`updateContactDirectory`, `linkWorkspaceToContactDirectory`,
 * `unlinkWorkspaceFromContactDirectory`), which decide what a save may do; don't import this module from
 * anywhere else.
 */

/** Trims a name. Every directory has one (spec decision 2), so a blank name is refused. */
export const normalizeName = (name: string): string => {
  const trimmed = name.trim();
  if (trimmed === "") throw new ContactDirectoryNameRequiredError();
  return trimmed;
};

export const runDirectoryTransaction = async <T>(operation: (tx: TClient) => Promise<T>): Promise<T> => {
  try {
    return await retryOnTransactionConflict(() => prisma.$transaction(operation));
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ContactDirectoryNameTakenError();
    throw error;
  }
};

const DIRECTORY_NAME_LOCK_PREFIX = "contact-directory-name:";

/**
 * Serializes the organization's directory name checks with their writes. Without it, two saves naming
 * different directories "Northwind" and "NORTHWIND" at once would each find the name free. Taken first in
 * the transaction, before the directory and workspace row locks, so the lock order stays the same.
 */
export const lockDirectoryNames = async (tx: TClient, organizationId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${DIRECTORY_NAME_LOCK_PREFIX + organizationId}))`;
};

/**
 * Names are unique in an organization whatever their case, so "northwind" can't sit next to "Northwind"
 * and look like the same directory. The database's unique index only catches the exact same spelling; a
 * case-insensitive one would fail the upgrade for workspaces named "Alpha" and "alpha". Run it under
 * {@link lockDirectoryNames}.
 */
export const assertDirectoryNameFree = async (
  tx: TClient,
  organizationId: string,
  name: string,
  exceptDirectoryId?: string
): Promise<void> => {
  const clash = await tx.contactDirectory.findFirst({
    where: {
      organizationId,
      name: { equals: name, mode: "insensitive" },
      ...(exceptDirectoryId ? { id: { not: exceptDirectoryId } } : {}),
    },
    select: { id: true },
  });
  if (clash) throw new ContactDirectoryNameTakenError();
};

type TDirectorySnapshot = { name: string; workspaceIds: string[]; isArchived: boolean };

/**
 * Whether the directory ends up archived (ADR 0064). Archiving is always asked for, never implied by a
 * save that leaves no workspaces, and only a directory with no workspaces can be archived. An archived
 * directory gets workspaces only by being unarchived in the same save; unarchiving needs none.
 */
const getNextArchived = ({
  wasArchived,
  isArchived,
  nextWorkspaceCount,
  addedCount,
}: {
  wasArchived: boolean;
  isArchived: boolean | undefined;
  nextWorkspaceCount: number;
  addedCount: number;
}): boolean => {
  if (wasArchived) {
    if (isArchived === false) return false;
    if (addedCount > 0) throw new ContactDirectoryArchivedError();
    return true;
  }
  if (isArchived === true) {
    if (nextWorkspaceCount > 0) throw new ContactDirectoryArchiveHasWorkspacesError();
    return true;
  }
  return false;
};

/**
 * Pauses the surveys of the given workspaces that their removal cuts off (decision 2): an in-progress one
 * is paused, a scheduled one loses its publish date so it stays paused. One statement, so a survey that
 * completed meanwhile is left alone. Returns the ids it paused, for the audit log.
 */
const pauseTargetedSurveys = async (tx: TClient, workspaceIds: string[]): Promise<string[]> => {
  if (workspaceIds.length === 0) return [];
  const paused = await tx.survey.updateManyAndReturn({
    where: getTargetedSurveysWhere(workspaceIds),
    data: { status: "paused", publishOn: null },
    select: { id: true },
  });
  return paused.map(({ id }) => id);
};

export type TDirectorySave = {
  previous: TDirectorySnapshot;
  next: TDirectorySnapshot & { pausedSurveyIds: string[] };
};

/**
 * The one directory save every write goes through: under the directory's row lock (`FOR UPDATE`), then the
 * affected workspaces' row locks in id order, so two saves of one directory run one after the other and a
 * workspace can't join two directories at once. A write into the directory's contents takes the same
 * order (`lockWorkspaceDirectory`: the directory row `FOR KEY SHARE`, then the workspace row `FOR SHARE`),
 * so a save and a content write wait on each other instead of deadlocking.
 *
 * `nextWorkspaceIds` turns the workspaces the directory has, read under its lock, into the ones it should
 * have. `beforeRemoving` runs under the workspaces' locks, before anything is written, with the workspaces
 * the save would remove; a survey's targeting write holds its workspace's row `FOR SHARE`, so a check
 * there sees every targeting change committed before it. `beforeAdding` runs there too, with the
 * workspaces the directory has and the ones the save would add, so a check of them, or of the directory's
 * contents, sees every save of the directory and every content write committed before it.
 */
export const saveContactDirectory = async ({
  organizationId,
  directoryId,
  name,
  nextWorkspaceIds,
  isArchived,
  pauseSurveysInWorkspaceIds = [],
  expectedUpdatedAt,
  beforeRemoving,
  beforeAdding,
}: {
  organizationId: string;
  directoryId: string;
  name?: string;
  nextWorkspaceIds: (currentIds: string[]) => string[];
  isArchived?: boolean;
  pauseSurveysInWorkspaceIds?: string[];
  expectedUpdatedAt?: Date;
  beforeRemoving?: (tx: TClient, removing: string[]) => Promise<void>;
  beforeAdding?: (
    tx: TClient,
    current: ReadonlyArray<string>,
    adding: ReadonlyArray<string>
  ) => Promise<void>;
}): Promise<TDirectorySave> => {
  const nameChange = name === undefined ? undefined : normalizeName(name);

  return runDirectoryTransaction(async (tx) => {
    if (nameChange !== undefined) await lockDirectoryNames(tx, organizationId);
    const [directory] = await tx.$queryRaw<
      { id: string; name: string; isArchived: boolean; updatedAt: Date }[]
    >`
      SELECT "id", "name", "isArchived", "updated_at" AS "updatedAt" FROM "ContactDirectory"
      WHERE "organizationId" = ${organizationId} AND "id" = ${directoryId}
      FOR UPDATE
    `;
    if (!directory) throw new ContactDirectoryNotFoundError();
    if (expectedUpdatedAt && expectedUpdatedAt.getTime() !== directory.updatedAt.getTime()) {
      throw new ContactDirectoryChangedError(expectedUpdatedAt, directory.updatedAt);
    }

    const current = await tx.workspace.findMany({
      where: { contactDirectoryId: directoryId, organizationId },
      select: { id: true },
    });
    const currentIds = current.map(({ id }) => id).sort((a, b) => a.localeCompare(b));
    const nextIds = [...new Set(nextWorkspaceIds(currentIds))].sort((a, b) => a.localeCompare(b));
    const adding = nextIds.filter((id) => !currentIds.includes(id));
    const removing = currentIds.filter((id) => !nextIds.includes(id));

    const nextArchived = getNextArchived({
      wasArchived: directory.isArchived,
      isArchived,
      nextWorkspaceCount: nextIds.length,
      addedCount: adding.length,
    });

    const nextName = nameChange ?? directory.name;
    if (nextName !== directory.name) {
      await assertDirectoryNameFree(tx, organizationId, nextName, directoryId);
    }

    const locked = await lockWorkspaces(tx, organizationId, [...adding, ...removing]);
    if (beforeRemoving && removing.length > 0) await beforeRemoving(tx, removing);
    if (beforeAdding && adding.length > 0) await beforeAdding(tx, currentIds, adding);

    const pausedSurveyIds = await pauseTargetedSurveys(
      tx,
      removing.filter((id) => pauseSurveysInWorkspaceIds.includes(id))
    );
    if (removing.length > 0) {
      await tx.workspace.updateMany({
        where: { id: { in: removing }, organizationId, contactDirectoryId: directoryId },
        data: { contactDirectoryId: null },
      });
    }
    await addWorkspacesToDirectory(tx, { organizationId, directoryId, workspaceIds: adding, locked });

    const changed =
      nextName !== directory.name ||
      nextArchived !== directory.isArchived ||
      adding.length > 0 ||
      removing.length > 0;
    if (changed) {
      // `updatedAt` is set even when only the workspaces changed, which writes no other column. It moves
      // at least a millisecond past the locked value, so a save landing inside the stored millisecond
      // still invalidates a precondition instead of letting a second PATCH reuse the old one.
      const updatedAt = new Date(Math.max(Date.now(), directory.updatedAt.getTime() + 1));
      await tx.contactDirectory.update({
        where: { id: directoryId },
        data: { name: nextName, isArchived: nextArchived, updatedAt },
      });
    }

    return {
      previous: { name: directory.name, workspaceIds: currentIds, isArchived: directory.isArchived },
      next: { name: nextName, workspaceIds: nextIds, isArchived: nextArchived, pausedSurveyIds },
    };
  });
};
