import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere, visibleSurveySqlPredicate } from "@/lib/survey/visibility/predicate";
import { isUniqueConstraintError, retryOnTransactionConflict } from "@/lib/utils/prisma-error";
import type {
  TContactDirectory,
  TContactDirectoryList,
  TContactDirectoryMatchingKey,
  TContactDirectoryTargetedSurveys,
  TContactDirectoryWorkspaceRef,
} from "../types";
import {
  CONTACT_DIRECTORY_SHARED_MIN_WORKSPACES,
  CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT,
  getDefaultAttributeKeys,
} from "./constants";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryChangedError,
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNameTakenError,
  ContactDirectoryNotFoundError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
} from "./directory-errors";
import {
  type TClient,
  addWorkspacesToDirectory,
  getTargetedSurveysWhere,
  lockWorkspaces,
} from "./directory-workspaces";

/** Trims a name. Every directory has one (spec decision 2), so a blank name is refused. */
const normalizeName = (name: string): string => {
  const trimmed = name.trim();
  if (trimmed === "") throw new ContactDirectoryNameRequiredError();
  return trimmed;
};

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

/**
 * Who a targeted-survey answer is for (ENG-7746): it names only the surveys this caller could read
 * anyway, in a workspace they may read and visible to them (ENG-3282, `visibleSurveySqlPredicate`), and
 * only counts the others. The caller resolves it once per request, as every other survey read does.
 */
export type TTargetedSurveysViewer = Readonly<{
  actor: TSurveyActorContext;
  readableWorkspaceIds: ReadonlyArray<string>;
}>;

type TTargetedSurveyRow = {
  /** Null on the row that only carries the counts of a workspace whose surveys the viewer can't read. */
  id: string | null;
  name: string | null;
  workspaceId: string;
  status: "inProgress" | "paused";
  visible: boolean;
  totalCount: number;
  hiddenCount: number;
};

/**
 * For each workspace of the directory, the surveys its removal would cut off (decision 2), so the Manage
 * dialog and the v3 list can show them before the save: the first `CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT`
 * by name of those `viewer` can read, how many there are, and how many of them `viewer` can't read.
 * Null when the organization has no such directory.
 *
 * One query with window functions caps each workspace's list, where Prisma would read every survey. Its
 * filter is `getTargetedSurveysWhere`, which the save's pause uses, written in SQL; the integration test
 * checks the two list the same surveys. Visibility is decided in the same query, never as a post-filter,
 * and a hidden survey's id and name never leave it: a workspace with only hidden surveys yields one row
 * carrying its counts.
 */
export const getContactDirectoryTargetedSurveys = async (
  organizationId: string,
  directoryId: string,
  viewer: TTargetedSurveysViewer
): Promise<TContactDirectoryTargetedSurveys | null> => {
  const directory = await prisma.contactDirectory.findFirst({
    where: { id: directoryId, organizationId },
    select: { id: true },
  });
  if (!directory) return null;

  const workspaces = await prisma.workspace.findMany({
    where: { contactDirectoryId: directoryId, organizationId },
    select: { id: true },
    orderBy: { name: "asc" },
  });
  const readableWorkspaceIds = [...viewer.readableWorkspaceIds];
  const surveys =
    workspaces.length === 0
      ? []
      : await prisma.$queryRaw<TTargetedSurveyRow[]>`
          SELECT
            CASE WHEN "visible" THEN "id" END AS "id",
            CASE WHEN "visible" THEN "name" END AS "name",
            "workspaceId", "status", "visible", "totalCount", "hiddenCount"
          FROM (
            SELECT "id", "name", "workspaceId", "status", "visible",
              (COUNT(*) OVER (PARTITION BY "workspaceId"))::int AS "totalCount",
              (COUNT(*) FILTER (WHERE NOT "visible") OVER (PARTITION BY "workspaceId"))::int AS "hiddenCount",
              ROW_NUMBER() OVER (PARTITION BY "workspaceId", "visible" ORDER BY "name", "id") AS "position"
            FROM (
              SELECT s."id", s."name", s."workspaceId", s."status",
                (s."workspaceId" = ANY(${readableWorkspaceIds}::text[])
                  AND ${visibleSurveySqlPredicate(viewer.actor, "s")}) AS "visible"
              FROM "Survey" s
              JOIN "Segment" seg ON seg."id" = s."segmentId"
              WHERE s."workspaceId" IN (${Prisma.join(workspaces.map(({ id }) => id))})
                AND s."type" = 'app'
                AND s."archivedAt" IS NULL
                AND seg."filters" <> '[]'::jsonb
                AND (s."status" = 'inProgress' OR (s."status" = 'paused' AND s."publishOn" IS NOT NULL))
            ) targeted
          ) ranked
          WHERE ("visible" AND "position" <= ${CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT})
            OR (NOT "visible" AND "position" = 1)
          ORDER BY "workspaceId", "visible" DESC, "position"
        `;

  const rowsByWorkspace = Map.groupBy(surveys, (survey) => survey.workspaceId);
  return {
    workspaces: workspaces.map(({ id }) => {
      const ofWorkspace = rowsByWorkspace.get(id) ?? [];
      return {
        workspaceId: id,
        surveys: ofWorkspace.flatMap((survey) =>
          survey.visible && survey.id !== null && survey.name !== null
            ? [
                {
                  id: survey.id,
                  name: survey.name,
                  status: survey.status === "inProgress" ? ("inProgress" as const) : ("scheduled" as const),
                },
              ]
            : []
        ),
        totalCount: ofWorkspace[0]?.totalCount ?? 0,
        hiddenCount: ofWorkspace[0]?.hiddenCount ?? 0,
      };
    }),
  };
};

/** The organization a directory belongs to, so a route can authorize against it. */
export const getContactDirectoryOrganizationId = async (directoryId: string): Promise<string | null> => {
  const directory = await prisma.contactDirectory.findUnique({
    where: { id: directoryId },
    select: { organizationId: true },
  });
  return directory?.organizationId ?? null;
};

const runDirectoryTransaction = async <T>(operation: (tx: TClient) => Promise<T>): Promise<T> => {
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
const lockDirectoryNames = async (tx: TClient, organizationId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${DIRECTORY_NAME_LOCK_PREFIX + organizationId}))`;
};

/**
 * Names are unique in an organization whatever their case, so "northwind" can't sit next to "Northwind"
 * and look like the same directory. The database's unique index only catches the exact same spelling; a
 * case-insensitive one would fail the upgrade for workspaces named "Alpha" and "alpha". Run it under
 * {@link lockDirectoryNames}.
 */
const assertDirectoryNameFree = async (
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

type TDirectorySave = {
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
 * workspaces the directory has and the ones the save would add, so a check of them sees every save of the
 * directory committed before it.
 */
const saveContactDirectory = async ({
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
  beforeAdding?: (current: ReadonlyArray<string>, adding: ReadonlyArray<string>) => void;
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
    if (beforeAdding && adding.length > 0) beforeAdding(currentIds, adding);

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
      // `updatedAt` is set even when only the workspaces changed, which writes no other column.
      await tx.contactDirectory.update({
        where: { id: directoryId },
        data: { name: nextName, isArchived: nextArchived, updatedAt: new Date() },
      });
    }

    return {
      previous: { name: directory.name, workspaceIds: currentIds, isArchived: directory.isArchived },
      next: { name: nextName, workspaceIds: nextIds, isArchived: nextArchived, pausedSurveyIds },
    };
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

/**
 * Links one workspace to the directory, leaving its other workspaces as they are. The workspace must have
 * no directory (decision 3: never moved out of another one), and an archived directory takes none (ADR
 * 0064). Linking a workspace the directory already has changes nothing.
 *
 * A directory with workspaces takes another only from a caller who can already write its contents
 * (ENG-7746, ADR 0065): one of `writableWorkspaceIds`, the directory's workspaces the caller holds write
 * on, must still be linked when the save holds the directory's lock, or the link throws
 * {@link ContactDirectoryContentsNotWritableError}. So an unlink of the caller's last such workspace that
 * commits first refuses the link. A directory with none has no contents anyone reaches, and takes it.
 */
export const linkWorkspaceToContactDirectory = ({
  organizationId,
  directoryId,
  workspaceId,
  writableWorkspaceIds,
}: {
  organizationId: string;
  directoryId: string;
  workspaceId: string;
  writableWorkspaceIds: ReadonlyArray<string>;
}): Promise<TDirectorySave> =>
  saveContactDirectory({
    organizationId,
    directoryId,
    nextWorkspaceIds: (currentIds) => [...currentIds, workspaceId],
    beforeAdding: (current) => {
      if (current.length > 0 && !current.some((id) => writableWorkspaceIds.includes(id))) {
        throw new ContactDirectoryContentsNotWritableError();
      }
    },
  });

/** Most targeted surveys an unlink refusal names; it counts the rest. */
const UNLINK_REFUSAL_SURVEYS_LIMIT = CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT;

/**
 * Refuses an unlink that made no choice for the surveys it cuts off, naming the ones `viewer` can read
 * and counting the rest. Runs under the workspace's row lock, so a survey targeted meanwhile through a
 * saved segment is seen.
 */
const assertNoTargetedSurveys = async (
  tx: TClient,
  removing: string[],
  viewer: TTargetedSurveysViewer
): Promise<void> => {
  const where = getTargetedSurveysWhere(removing);
  const readable = removing.filter((id) => viewer.readableWorkspaceIds.includes(id));
  const visibleWhere: Prisma.SurveyWhereInput = {
    AND: [where, { workspaceId: { in: readable } }, buildVisibleSurveyWhere(viewer.actor)],
  };
  const [totalCount, visibleCount, surveys] = await Promise.all([
    tx.survey.count({ where }),
    tx.survey.count({ where: visibleWhere }),
    tx.survey.findMany({
      where: visibleWhere,
      select: { id: true, name: true, status: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: UNLINK_REFUSAL_SURVEYS_LIMIT,
    }),
  ]);
  if (totalCount === 0) return;
  throw new ContactDirectoryWorkspaceHasTargetedSurveysError(
    removing[0],
    surveys.map(({ id, name, status }) => ({
      id,
      name,
      // The where admits only in-progress surveys and scheduled (paused) ones.
      status: status === "inProgress" ? "inProgress" : "paused",
    })),
    // Counted apart, so a survey that changed between the two counts can't make this negative.
    { totalCount, hiddenCount: Math.max(0, totalCount - visibleCount) }
  );
};

/**
 * Unlinks one workspace from the directory, which only clears its link (ADR 0063). When surveys of the
 * workspace target the directory (decision 2), `targetedSurveys` says what happens to them: `pause` pauses
 * them in the same transaction, `keep` leaves them, so they reach nobody until the workspace is linked
 * again. Without it, such an unlink throws {@link ContactDirectoryWorkspaceHasTargetedSurveysError} and
 * writes nothing. Unlinking a workspace the directory doesn't have changes nothing.
 */
export const unlinkWorkspaceFromContactDirectory = ({
  organizationId,
  directoryId,
  workspaceId,
  targetedSurveys,
  viewer,
}: {
  organizationId: string;
  directoryId: string;
  workspaceId: string;
  targetedSurveys?: "pause" | "keep";
  /** Whose eyes the refusal is for: it names only the surveys they can read. */
  viewer: TTargetedSurveysViewer;
}): Promise<TDirectorySave> =>
  saveContactDirectory({
    organizationId,
    directoryId,
    nextWorkspaceIds: (currentIds) => currentIds.filter((id) => id !== workspaceId),
    pauseSurveysInWorkspaceIds: targetedSurveys === "pause" ? [workspaceId] : [],
    beforeRemoving:
      targetedSurveys === undefined
        ? (tx, removing) => assertNoTargetedSurveys(tx, removing, viewer)
        : undefined,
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
