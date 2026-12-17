import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ensureV3WorkspaceLanguages } from "@/app/api/v3/surveys/languages";
import { lockSurveyVisibility } from "@/lib/authzed/survey";
import { surveyOutboundVisibilitySelect } from "@/lib/survey/visibility/outbound";
import { getSurveyNotDeletingWhere } from "@/modules/survey/archive/lib/purge-eligibility";
import type { TCreativeDisplayStatus } from "./display-status";
import { creativeDeliveryGapSql, creativeDisplayStatusSql } from "./display-status-sql";

/**
 * The creatives storage boundary: every Prisma call the creative service makes, and nothing else. The
 * service and the v3 operations hold the rules; tests replace this module to drive them.
 */

/** What a Destination check and the `destination` group need from the linked survey. */
const destinationSurveySelect = {
  id: true,
  name: true,
  type: true,
  status: true,
  archivedAt: true,
  singleUse: true,
  pin: true,
  ...surveyOutboundVisibilitySelect,
} satisfies Prisma.SurveySelect;

export type TDestinationSurveyFacts = Prisma.SurveyGetPayload<{ select: typeof destinationSurveySelect }>;

/**
 * What the `destination` group and the opener's derived status need from the Pop-up a feedback button
 * or a banner opens: its name, and the facts its own derived status is computed from.
 */
const destinationPopupSelect = {
  id: true,
  name: true,
  type: true,
  status: true,
  archivedAt: true,
  startAt: true,
  endAt: true,
  content: true,
  surveyId: true,
  linkUrl: true,
  showOn: true,
  survey: { select: { status: true, archivedAt: true } },
  _count: { select: { triggers: true } },
} satisfies Prisma.CreativeSelect;

export type TDestinationPopupFacts = Prisma.CreativeGetPayload<{ select: typeof destinationPopupSelect }>;

export const creativeRecordInclude = {
  triggers: { select: { actionClassId: true }, orderBy: { createdAt: "asc" } },
  languages: { select: { default: true, enabled: true, language: { select: { code: true } } } },
  survey: { select: destinationSurveySelect },
  popup: { select: destinationPopupSelect },
  creator: { select: { name: true } },
} satisfies Prisma.CreativeInclude;

export type TCreativeRecord = Prisma.CreativeGetPayload<{ include: typeof creativeRecordInclude }>;

export type TCreativeTx = Prisma.TransactionClient;

/** The columns a write sets on the row itself; triggers and languages travel beside it. */
export type TCreativeRowData = {
  name: string;
  status: TCreativeRecord["status"];
  publishedAt: Date | null;
  archivedAt: Date | null;
  content: Prisma.InputJsonValue;
  styling: Prisma.InputJsonValue;
  autoSelectLanguage: boolean | null;
  surveyId: string | null;
  linkUrl: string | null;
  /** The Pop-up a feedback button or a banner opens. */
  popupId: string | null;
  /** A Pop-up's brand kit (ADR 0109); `null` for the other types. */
  brandKitId: string | null;
  /** A Pop-up's delay in seconds; `null` for the other types. */
  delaySeconds: number | null;
  showOn: TCreativeRecord["showOn"];
  showConditions: Prisma.InputJsonValue | null;
  displayPercentage: number | null;
  startAt: Date | null;
  endAt: Date | null;
};

export type TCreativeWriteData = {
  row: TCreativeRowData;
  /** Replaces every trigger when given; left alone when omitted. */
  actionClassIds?: string[];
  /** Replaces every language when given; left alone when omitted. */
  languages?: { languageId: string; default: boolean; enabled: boolean }[];
};

const toRowInput = (row: TCreativeRowData) => ({
  ...row,
  showConditions: row.showConditions ?? Prisma.DbNull,
});

export const findCreativeWorkspaceId = async (creativeId: string): Promise<string | null> => {
  const creative = await prisma.creative.findUnique({
    where: { id: creativeId },
    select: { workspaceId: true },
  });
  return creative?.workspaceId ?? null;
};

export const findCreativeRecord = (
  creativeId: string,
  workspaceId: string
): Promise<TCreativeRecord | null> =>
  prisma.creative.findFirst({ where: { id: creativeId, workspaceId }, include: creativeRecordInclude });

/**
 * The creative as stored now, its row locked FOR UPDATE until the transaction ends: every write that
 * changes an existing creative plans from this read, so a change committed meanwhile (a pause, an
 * archive, a survey-side unlink) is what it builds on rather than something it overwrites. `null` when
 * no such creative is in the workspace.
 */
export const lockCreativeRecord = async (
  tx: TCreativeTx,
  creativeId: string,
  workspaceId: string
): Promise<TCreativeRecord | null> => {
  await tx.$queryRaw`
    SELECT 1 FROM "Creative" WHERE "id" = ${creativeId} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
  return tx.creative.findFirst({ where: { id: creativeId, workspaceId }, include: creativeRecordInclude });
};

export type TCreativeListSortBy = "updatedAt" | "createdAt" | "name";

export type TCreativePageQuery = {
  workspaceId: string;
  sortBy: TCreativeListSortBy;
  /** The last row of the previous page: its sort value (ISO instant or name) and id. */
  after: { value: string; id: string } | null;
  /** Rows to read; the caller asks for one more than a page to learn whether another follows. */
  take: number;
  name?: string;
  types?: string[];
  surveyId?: string;
  /** Only the creatives that open this Pop-up. */
  popupId?: string;
  /** Derived statuses to keep; omitted keeps every status but `archived`. */
  displayStatuses?: TCreativeDisplayStatus[];
  now: Date;
};

const SORT_COLUMNS: Record<TCreativeListSortBy, { column: Prisma.Sql; direction: "ASC" | "DESC" }> = {
  updatedAt: { column: Prisma.raw('c."updated_at"'), direction: "DESC" },
  createdAt: { column: Prisma.raw('c."created_at"'), direction: "DESC" },
  name: { column: Prisma.raw('c."name"'), direction: "ASC" },
};

const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`);

/**
 * One keyset page of a workspace's creatives, in order. Raw SQL because the status filter is the
 * derived `displayStatus` (the SQL twin) and the page condition a row comparison, neither of which
 * Prisma's query builder can express; the rows themselves are then read through Prisma.
 */
export const findCreativeRecordsPage = async (query: TCreativePageQuery): Promise<TCreativeRecord[]> => {
  const sort = SORT_COLUMNS[query.sortBy];
  const displayStatus = creativeDisplayStatusSql(
    {
      status: Prisma.raw('c."status"'),
      archivedAt: Prisma.raw('c."archivedAt"'),
      startAt: Prisma.raw('c."startAt"'),
      endAt: Prisma.raw('c."endAt"'),
      surveyStatus: Prisma.raw('s."status"'),
      surveyArchivedAt: Prisma.raw('s."archivedAt"'),
      deliveryGap: creativeDeliveryGapSql("c"),
      // The opened Pop-up's own derived status, by the same expression over its row and its survey.
      popupStatus: Prisma.sql`(CASE WHEN p."id" IS NULL THEN NULL ELSE ${creativeDisplayStatusSql(
        {
          status: Prisma.raw('p."status"'),
          archivedAt: Prisma.raw('p."archivedAt"'),
          startAt: Prisma.raw('p."startAt"'),
          endAt: Prisma.raw('p."endAt"'),
          surveyStatus: Prisma.raw('ps."status"'),
          surveyArchivedAt: Prisma.raw('ps."archivedAt"'),
          deliveryGap: creativeDeliveryGapSql("p"),
        },
        query.now
      )} END)`,
    },
    query.now
  );

  const conditions: Prisma.Sql[] = [Prisma.sql`c."workspaceId" = ${query.workspaceId}`];
  if (query.name) {
    const namePattern = `%${escapeLikePattern(query.name)}%`;
    conditions.push(Prisma.sql`c."name" ILIKE ${namePattern}`);
  }
  if (query.types?.length) {
    conditions.push(Prisma.sql`c."type"::text IN (${Prisma.join(query.types)})`);
  }
  if (query.surveyId) {
    conditions.push(Prisma.sql`c."surveyId" = ${query.surveyId}`);
  }
  if (query.popupId) {
    conditions.push(Prisma.sql`c."popupId" = ${query.popupId}`);
  }
  conditions.push(
    query.displayStatuses?.length
      ? Prisma.sql`${displayStatus} IN (${Prisma.join(query.displayStatuses)})`
      : Prisma.sql`c."archivedAt" IS NULL`
  );
  if (query.after) {
    const value = query.sortBy === "name" ? query.after.value : new Date(query.after.value);
    const comparison = Prisma.raw(sort.direction === "DESC" ? "<" : ">");
    conditions.push(Prisma.sql`(${sort.column}, c."id") ${comparison} (${value}, ${query.after.id})`);
  }

  const direction = Prisma.raw(sort.direction);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT c."id"
    FROM "Creative" c
    LEFT JOIN "Survey" s ON s."id" = c."surveyId"
    LEFT JOIN "Creative" p ON p."id" = c."popupId" AND p."workspaceId" = c."workspaceId"
    LEFT JOIN "Survey" ps ON ps."id" = p."surveyId"
    WHERE ${Prisma.join(conditions, " AND ")}
    ORDER BY ${sort.column} ${direction}, c."id" ${direction}
    LIMIT ${query.take}
  `;
  if (rows.length === 0) return [];

  const records = await prisma.creative.findMany({
    where: { id: { in: rows.map(({ id }) => id) }, workspaceId: query.workspaceId },
    include: creativeRecordInclude,
  });
  const byId = new Map(records.map((record) => [record.id, record]));
  return rows.flatMap(({ id }) => byId.get(id) ?? []);
};

export const runInCreativeTransaction = <T>(fn: (tx: TCreativeTx) => Promise<T>): Promise<T> =>
  prisma.$transaction(fn);

/**
 * The survey a write links, under the survey's visibility lock (the one a Restrict and a save turning on
 * single-use or a PIN take), so linking and those changes can't interleave. The row is locked too,
 * FOR KEY SHARE: a survey delete holds it FOR UPDATE while it checks for linked creatives, so a link
 * waits for that delete and then finds no survey, instead of failing on the foreign key. `null` when no
 * such survey is in the workspace, or when it is being deleted (`purgingAt` set): its rows are already
 * going in batches, so nothing may link it (ENG-7803).
 */
export const lockDestinationSurvey = async (
  tx: TCreativeTx,
  surveyId: string,
  workspaceId: string
): Promise<TDestinationSurveyFacts | null> => {
  await lockSurveyVisibility(tx, surveyId);
  await tx.$queryRaw`SELECT 1 FROM "Survey" WHERE "id" = ${surveyId} FOR KEY SHARE`;
  return tx.survey.findFirst({
    where: { id: surveyId, workspaceId, ...getSurveyNotDeletingWhere() },
    select: destinationSurveySelect,
  });
};

/**
 * The Pop-up a write links as a Destination, its row locked FOR KEY SHARE: a Pop-up delete holds it
 * FOR UPDATE while it checks for the creatives that open it, so a link waits for that delete and then
 * finds no Pop-up, instead of failing on the foreign key. `null` when no creative with this id is in the
 * workspace; the caller checks that it is a Pop-up and not archived.
 */
export const lockDestinationPopup = async (
  tx: TCreativeTx,
  popupId: string,
  workspaceId: string
): Promise<{ id: string; type: TCreativeRecord["type"]; archivedAt: Date | null } | null> => {
  await tx.$queryRaw`SELECT 1 FROM "Creative" WHERE "id" = ${popupId} AND "workspaceId" = ${workspaceId} FOR KEY SHARE`;
  return tx.creative.findFirst({
    where: { id: popupId, workspaceId },
    select: { id: true, type: true, archivedAt: true },
  });
};

/** The workspace's Workspace default kit: the kit a new Pop-up starts with (ADR 0109). */
export const findWorkspaceDefaultBrandKitId = async (
  workspaceId: string,
  client: Pick<TCreativeTx, "workspace"> = prisma
): Promise<string | null> =>
  (await client.workspace.findUnique({ where: { id: workspaceId }, select: { defaultBrandKitId: true } }))
    ?.defaultBrandKitId ?? null;

export const findWorkspaceActionClassIds = async (
  tx: TCreativeTx,
  workspaceId: string,
  actionClassIds: string[]
): Promise<string[]> => {
  if (actionClassIds.length === 0) return [];
  const found = await tx.actionClass.findMany({
    where: { id: { in: actionClassIds }, workspaceId },
    select: { id: true },
  });
  return found.map(({ id }) => id);
};

/** The workspace `Language` rows for these codes, created when missing (as v3 surveys do). */
export const ensureCreativeLanguages = async (
  tx: TCreativeTx,
  workspaceId: string,
  languages: { code: string; default: boolean; enabled: boolean }[]
): Promise<NonNullable<TCreativeWriteData["languages"]>> => {
  const ensured = await ensureV3WorkspaceLanguages(workspaceId, languages, undefined, tx);
  return ensured.map(({ language, default: isDefault, enabled }) => ({
    languageId: language.id,
    default: isDefault,
    enabled,
  }));
};

export const insertCreativeRecord = (
  tx: TCreativeTx,
  input: {
    workspaceId: string;
    type: TCreativeRecord["type"];
    createdBy: string | null;
  } & Required<TCreativeWriteData>
): Promise<TCreativeRecord> =>
  tx.creative.create({
    data: {
      ...toRowInput(input.row),
      type: input.type,
      workspaceId: input.workspaceId,
      createdBy: input.createdBy,
      triggers: { create: input.actionClassIds.map((actionClassId) => ({ actionClassId })) },
      languages: { create: input.languages },
    },
    include: creativeRecordInclude,
  });

/** Replaces the row's columns, and its triggers and languages when given: the stored state becomes `data`. */
export const replaceCreativeRecord = (
  tx: TCreativeTx,
  creativeId: string,
  workspaceId: string,
  data: TCreativeWriteData
): Promise<TCreativeRecord> =>
  tx.creative.update({
    where: { id: creativeId, workspaceId },
    data: {
      ...toRowInput(data.row),
      ...(data.actionClassIds && {
        triggers: {
          deleteMany: {},
          create: data.actionClassIds.map((actionClassId) => ({ actionClassId })),
        },
      }),
      ...(data.languages && { languages: { deleteMany: {}, create: data.languages } }),
    },
    include: creativeRecordInclude,
  });

/** The columns a lifecycle change (archive, restore) owns; it writes these and nothing else. */
export type TCreativeLifecycleColumns = Partial<
  Pick<TCreativeRowData, "status" | "archivedAt" | "surveyId" | "popupId">
>;

export const updateCreativeLifecycleColumns = (
  tx: TCreativeTx,
  creativeId: string,
  workspaceId: string,
  columns: TCreativeLifecycleColumns
): Promise<TCreativeRecord> =>
  tx.creative.update({
    where: { id: creativeId, workspaceId },
    data: columns,
    include: creativeRecordInclude,
  });

/**
 * Pauses every non-archived, In progress creative the survey opens whose schedule has not ended, in one
 * statement, and returns the ids it paused. Writes `status` (and `updatedAt`) and nothing else. Each row
 * is locked as the statement reaches it, and one a concurrent write changed meanwhile is checked again
 * against these conditions once that write commits, so a creative paused, closed or archived in between
 * is left alone.
 */
export const pauseSurveyCreativeRecords = async (
  tx: TCreativeTx,
  surveyId: string,
  workspaceId: string,
  now: Date
): Promise<string[]> => {
  const paused = await tx.creative.updateManyAndReturn({
    // A finished schedule shows Closed and nothing brings it back, so pausing it would only relabel it.
    where: {
      surveyId,
      workspaceId,
      archivedAt: null,
      status: "inProgress",
      OR: [{ endAt: null }, { endAt: { gt: now } }],
    },
    data: { status: "paused" },
    select: { id: true },
  });
  return paused.map(({ id }) => id);
};

/** Deletes the creative; its triggers and languages (and, later, its counts) go with it by cascade. */
export const deleteCreativeRecord = async (
  creativeId: string,
  workspaceId: string,
  client: Pick<TCreativeTx, "creative"> = prisma
): Promise<void> => {
  await client.creative.delete({ where: { id: creativeId, workspaceId } });
};

/**
 * Locks a Pop-up's row FOR UPDATE before it is deleted, so a write linking it as a Destination
 * (`lockDestinationPopup`) waits for the delete. `false` when no such creative is in the workspace.
 */
export const lockPopupForDelete = async (
  tx: TCreativeTx,
  popupId: string,
  workspaceId: string
): Promise<boolean> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Creative" WHERE "id" = ${popupId} AND "workspaceId" = ${workspaceId} FOR UPDATE
  `;
  return rows.length > 0;
};
