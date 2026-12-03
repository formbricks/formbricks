import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere, visibleSurveySqlPredicate } from "@/lib/survey/visibility/predicate";
import type { TContactDirectoryTargetedSurveys } from "../types";
import { CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT } from "./constants";
import {
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
} from "./directory-errors";
import { type TDirectorySave, saveContactDirectory } from "./directory-service";
import { type TClient, getTargetedSurveysWhere } from "./directory-workspaces";

/**
 * A contact directory's workspaces, one at a time (ADR 0063, ADR 0065): link one, unlink one, and the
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
};

/** The targeted-survey rows of `workspaceIds`, visibility decided for the viewer resolved for them. */
const targetedSurveyRows = async (
  workspaceIds: string[],
  viewerFor: TTargetedSurveysViewerFor
): Promise<TTargetedSurveyRow[]> => {
  const viewer = await viewerFor(workspaceIds);
  const readableWorkspaceIds = [...viewer.readableWorkspaceIds];
  return prisma.$queryRaw<TTargetedSurveyRow[]>`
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
  const surveys =
    workspaces.length === 0
      ? []
      : await targetedSurveyRows(
          workspaces.map(({ id }) => id),
          viewerFor
        );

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
export const unlinkWorkspaceFromContactDirectory = (
  params: {
    organizationId: string;
    directoryId: string;
    workspaceId: string;
  } & (
    | { targetedSurveys: "pause" | "keep" }
    | {
        targetedSurveys?: undefined;
        /** Whose eyes the refusal is for: it names only the surveys they can read. */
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
    beforeRemoving:
      params.targetedSurveys === undefined
        ? (tx, removing) => assertNoTargetedSurveys(tx, removing, params.viewer)
        : undefined,
  });
};
