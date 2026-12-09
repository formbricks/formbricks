import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { isAwaitingProjection } from "@/lib/survey/visibility/policy";
import { visibleSurveySqlPredicate } from "@/lib/survey/visibility/predicate";
import type { TContactDirectoryTargetedSurveys } from "../types";
import { CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT } from "./constants";
import {
  ContactDirectoryPauseUnwritableSurveysError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
} from "./directory-errors";
import { type TDirectoryContentsWriteAccess, assertMayLinkInto } from "./directory-link-access";
import { type TDirectorySave, saveContactDirectory } from "./directory-save";
import type { TClient } from "./directory-workspaces";

/**
 * A contact directory's workspaces, one at a time (ADR 0063, ADR 0070): link one, unlink one, and the
 * surveys an unlink would cut off. Every change is a save of the directory (`saveContactDirectory`), under
 * its lock.
 */

/**
 * Who a targeted-survey answer is for (ENG-7746): it names only the surveys this caller could read
 * anyway, in a workspace they may read and visible to them (ENG-3282, `visibleSurveySqlPredicate`), and
 * only counts the others. The caller resolves it once per request, as every other survey read does.
 */
export type TTargetedSurveysViewer = Readonly<{
  actor: TSurveyActorContext;
  readableWorkspaceIds: ReadonlyArray<string>;
  /**
   * ENG-3282 defence in depth, as the survey list applies it: of the settled survey ids, the ones the
   * graph also lets this caller read. `null` when there is no actor to confirm with, and the SQL
   * predicate stands alone.
   */
  readableSurveyIds: ((surveyIds: ReadonlyArray<string>) => Promise<ReadonlySet<string>>) | null;
}>;

/** Resolves the viewer for the workspaces an answer covers, once they are known. */
export type TTargetedSurveysViewerFor = (
  workspaceIds: ReadonlyArray<string>
) => Promise<TTargetedSurveysViewer>;

type TTargetedSurveyRow = {
  /** Null on the row that only carries the counts of a workspace whose surveys the viewer can't read. */
  id: string | null;
  name: string | null;
  workspaceId: string;
  status: "inProgress" | "paused";
  visible: boolean;
  totalCount: number;
  hiddenCount: number;
  /** Whether the graph holds this row's visibility version (`isAwaitingProjection`). */
  visibilityVersion: number;
  visibilityProjectedVersion: number;
};

/**
 * The targeted-survey rows of `workspaceIds`, visibility decided for `viewer`, in one statement: the
 * counts and the capped named list come from the same snapshot, so they always agree. Ordered by
 * workspace, then the visible rows by name and id, then the one row of hidden counts.
 */
const targetedSurveyRows = async (
  client: TClient,
  workspaceIds: string[],
  viewer: TTargetedSurveysViewer
): Promise<TTargetedSurveyRow[]> => {
  const readableWorkspaceIds = [...viewer.readableWorkspaceIds];
  const rows = await client.$queryRaw<TTargetedSurveyRow[]>`
    SELECT
      CASE WHEN "visible" THEN "id" END AS "id",
      CASE WHEN "visible" THEN "name" END AS "name",
      "workspaceId", "status", "visible", "totalCount", "hiddenCount",
      "visibilityVersion", "visibilityProjectedVersion"
    FROM (
      SELECT "id", "name", "workspaceId", "status", "visible", "visibilityVersion", "visibilityProjectedVersion",
        (COUNT(*) OVER (PARTITION BY "workspaceId"))::int AS "totalCount",
        (COUNT(*) FILTER (WHERE NOT "visible") OVER (PARTITION BY "workspaceId"))::int AS "hiddenCount",
        ROW_NUMBER() OVER (PARTITION BY "workspaceId", "visible" ORDER BY "name", "id") AS "position"
      FROM (
        SELECT s."id", s."name", s."workspaceId", s."status",
          s."visibilityVersion", s."visibilityProjectedVersion",
          -- COALESCE: the predicate's "or one they own" is NULL for a survey with no owner, and a
          -- NULL "visible" would drop the survey from both the list and the hidden count.
          COALESCE(s."workspaceId" = ANY(${readableWorkspaceIds}::text[])
            AND ${visibleSurveySqlPredicate(viewer.actor, "s")}, false) AS "visible"
        FROM "Survey" s
        JOIN "Segment" seg ON seg."id" = s."segmentId"
        WHERE s."workspaceId" IN (${Prisma.join(workspaceIds)})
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
  return confirmSettledRows(rows, viewer.readableSurveyIds);
};

/**
 * ENG-3282 defence in depth, as the survey list applies it: the SQL predicate scopes the rows, and the
 * graph confirms each settled one in a single bulk check. A row it denies is a projection bug: it is
 * moved to the hidden side, so its id and name never leave (the list drops and counts it), and its
 * workspace's hiddenCount grows, keeping the counts consistent. A row whose version the graph does not
 * hold yet is decided from PostgreSQL facts, which the predicate already applied.
 */
const confirmSettledRows = async (
  rows: TTargetedSurveyRow[],
  readableSurveyIds: TTargetedSurveysViewer["readableSurveyIds"]
): Promise<TTargetedSurveyRow[]> => {
  const settled = rows.filter((row) => row.visible && row.id !== null && !isAwaitingProjection(row));
  if (!readableSurveyIds || settled.length === 0) return rows;

  const readable = await readableSurveyIds(settled.map(({ id }) => id as string));
  const denied = new Set(
    settled.filter(({ id }) => !readable.has(id as string)).map(({ id }) => id as string)
  );
  if (denied.size === 0) return rows;
  logger.warn({ deniedSurveyIds: [...denied] }, "Targeted-surveys preview admitted rows the graph denies");

  const deniedByWorkspace = Map.groupBy(
    settled.filter(({ id }) => denied.has(id as string)),
    ({ workspaceId }) => workspaceId
  );
  return rows.map((row) => {
    const deniedHere = deniedByWorkspace.get(row.workspaceId)?.length ?? 0;
    if (deniedHere === 0) return row;
    return {
      ...row,
      ...(row.id !== null && denied.has(row.id) ? { id: null, name: null, visible: false } : {}),
      hiddenCount: row.hiddenCount + deniedHere,
    };
  });
};

/**
 * For each workspace of the directory, the surveys its removal would cut off (decision 2), so the Manage
 * dialog and the v3 list can show them before the save: the first `CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT`
 * by name of those the viewer can read, how many there are, and how many of them the viewer can't read.
 * Null when the organization has no such directory. `viewerFor` is resolved for the directory's
 * workspaces, read here once, and not at all when there are none.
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
  viewerFor: TTargetedSurveysViewerFor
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
  const workspaceIds = workspaces.map(({ id }) => id);
  const surveys =
    workspaceIds.length === 0
      ? []
      : await targetedSurveyRows(prisma, workspaceIds, await viewerFor(workspaceIds));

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

/**
 * Whether the directory holds anything a link would expose: a contact, a custom attribute key or a shared
 * segment. The default keys every directory gets don't count, nor do private segments, which belong to a
 * survey. Run under the directory's lock, which every content write waits on.
 */
const directoryHoldsContents = async (tx: TClient, directoryId: string): Promise<boolean> => {
  const [contact, attributeKey, segment] = await Promise.all([
    tx.contact.findFirst({ where: { directoryId }, select: { id: true } }),
    tx.contactAttributeKey.findFirst({ where: { directoryId, type: "custom" }, select: { id: true } }),
    tx.segment.findFirst({ where: { directoryId, isPrivate: false }, select: { id: true } }),
  ]);
  return contact !== null || attributeKey !== null || segment !== null;
};

/** The organization's workspaces, read under the save's locks. */
const organizationWorkspaceIds = async (tx: TClient, organizationId: string): Promise<string[]> => {
  const rows = await tx.workspace.findMany({ where: { organizationId }, select: { id: true } });
  return rows.map(({ id }) => id);
};

/**
 * Links one workspace to the directory, leaving its other workspaces as they are. The workspace must have
 * no directory (decision 3: never moved out of another one), and an archived directory takes none (ADR
 * 0064). Linking a workspace the directory already has changes nothing.
 *
 * The link gives write on the directory's contents through the new workspace, so it is taken only from a
 * caller whose `access` already covers them (ENG-7746, ADR 0070, {@link assertMayLinkInto}): write on one
 * of the directory's workspaces, or, for a directory with none that still holds contacts, custom keys or
 * shared segments (unlinking and archiving keep them, ADR 0063), access covering the whole organization.
 * Only a truly empty directory takes it from anyone allowed to link. The decision reads the directory as
 * the save finds it under its lock, or the link throws `ContactDirectoryContentsNotWritableError`: an
 * unlink of the caller's last writable workspace, or a contact added, that commits first is seen.
 */
export const linkWorkspaceToContactDirectory = ({
  organizationId,
  directoryId,
  workspaceId,
  access,
}: {
  organizationId: string;
  directoryId: string;
  workspaceId: string;
  access: TDirectoryContentsWriteAccess;
}): Promise<TDirectorySave> =>
  saveContactDirectory({
    organizationId,
    directoryId,
    nextWorkspaceIds: (currentIds) => [...currentIds, workspaceId],
    beforeAdding: (tx, current) =>
      assertMayLinkInto({
        linkedWorkspaceIds: current,
        access,
        holdsContents: () => directoryHoldsContents(tx, directoryId),
        organizationWorkspaceIds: () => organizationWorkspaceIds(tx, organizationId),
      }),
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
  // The preview's query, so the refusal names and counts exactly what the confirm step showed.
  const rows = await targetedSurveyRows(tx, removing, viewer);
  if (rows.length === 0) return;
  // Each workspace's rows carry its counts; the first row of each is enough.
  const firstRows = [...Map.groupBy(rows, (row) => row.workspaceId).values()].map(
    (ofWorkspace) => ofWorkspace[0]
  );
  const totalCount = firstRows.reduce((sum, row) => sum + row.totalCount, 0);
  const hiddenCount = firstRows.reduce((sum, row) => sum + row.hiddenCount, 0);
  const surveys = rows
    .flatMap(({ id, name, status, visible }) =>
      visible && id !== null && name !== null ? [{ id, name, status }] : []
    )
    .slice(0, UNLINK_REFUSAL_SURVEYS_LIMIT);
  throw new ContactDirectoryWorkspaceHasTargetedSurveysError(removing[0], surveys, {
    totalCount,
    hiddenCount,
  });
};

/**
 * Refuses to pause the surveys an unlink cuts off while any of them is one `viewer` can't write. The
 * viewer holds write on the workspace (an unlink needs manage on it), so a survey it can't read there is
 * one it can't write (ENG-3282: the visibility predicate is the write rule's survey arms). Runs under the
 * workspace's row lock, the preview's query, so a survey targeted meanwhile is counted.
 */
const assertMayPauseTargetedSurveys = async (
  tx: TClient,
  removing: string[],
  viewer: TTargetedSurveysViewer
): Promise<void> => {
  const rows = await targetedSurveyRows(tx, removing, viewer);
  const hidden = rows.find((row) => row.hiddenCount > 0);
  if (hidden) throw new ContactDirectoryPauseUnwritableSurveysError(hidden.workspaceId);
};

const beforeUnlinking = (
  params: { targetedSurveys: "keep" } | { targetedSurveys?: "pause"; viewer: TTargetedSurveysViewer }
): ((tx: TClient, removing: string[]) => Promise<void>) | undefined => {
  if (params.targetedSurveys === "keep") return undefined;
  const { viewer } = params;
  return params.targetedSurveys === "pause"
    ? (tx, removing) => assertMayPauseTargetedSurveys(tx, removing, viewer)
    : (tx, removing) => assertNoTargetedSurveys(tx, removing, viewer);
};

/**
 * Unlinks one workspace from the directory, which only clears its link (ADR 0063). When surveys of the
 * workspace target the directory (decision 2), `targetedSurveys` says what happens to them: `pause` pauses
 * them in the same transaction (refused with {@link ContactDirectoryPauseUnwritableSurveysError} while
 * `viewer` can't write one of them), `keep` leaves them, so they reach nobody until the workspace is linked
 * again. Without it, such an unlink throws {@link ContactDirectoryWorkspaceHasTargetedSurveysError} and
 * writes nothing. Unlinking a workspace the directory doesn't have changes nothing.
 */
export const unlinkWorkspaceFromContactDirectory = (
  params: {
    organizationId: string;
    directoryId: string;
    workspaceId: string;
  } & (
    | { targetedSurveys: "keep" }
    | {
        targetedSurveys?: "pause";
        /**
         * Without `targetedSurveys`, whose eyes the refusal is for: it names only the surveys they can
         * read. With `pause`, who pauses: every survey paused must be one they can write.
         */
        viewer: TTargetedSurveysViewer;
      }
  )
): Promise<TDirectorySave> => {
  const { organizationId, directoryId, workspaceId } = params;
  return saveContactDirectory({
    organizationId,
    directoryId,
    nextWorkspaceIds: (currentIds) => currentIds.filter((id) => id !== workspaceId),
    pauseSurveysInWorkspaceIds: params.targetedSurveys === "pause" ? [workspaceId] : [],
    beforeRemoving: beforeUnlinking(params),
  });
};
