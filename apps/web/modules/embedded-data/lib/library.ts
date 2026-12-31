import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { type TEmbeddedData, getEmbeddedDataRowIssues } from "@formbricks/types/embedded-data";
import { isLegacySayableComputedType } from "@formbricks/types/embedded-data-mapping";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { assertNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS } from "../limits";
import {
  EmbeddedDataInUseError,
  EmbeddedDataKeyConflictError,
  type TCreateSharedEmbeddedDataInput,
  type TEmbeddedDataUsage,
  type TPromoteEmbeddedDataInput,
  type TResolveVisibleSurveyWhere,
  type TSharedEmbeddedData,
  type TSharedEmbeddedDataListItem,
  type TSharedEmbeddedDataWithUsage,
  type TSurveyEmbeddedField,
  type TUpdateSharedEmbeddedDataInput,
  getEmbeddedDataUsageTotal,
} from "../types";
import {
  SELECT_SHARED_FIELD,
  asSharedField,
  assertLibraryWithinCap,
  candidateRow,
  newLibraryRow,
  toCreateData,
  toStoredDefaultValue,
  withLibraryLock,
} from "./library-row";

/**
 * The shared Embedded Data library — with its bulk create (`library-bulk-create.ts`), the one place
 * that creates, edits, promotes and deletes a row with a `key`.
 *
 * Until this existed nothing wrote such a row: `reconcileEmbeddedData` only ever creates local ones
 * (`key: null`), because the legacy Variables and Hidden Fields cards it served knew nothing about a
 * workspace library. Every invariant that separates a library field from a local one therefore lives
 * here rather than being re-derived by the manager page, the editor's library picker and promote.
 *
 * **Every read and write is scoped by `workspaceId`, and none of them takes it on trust from the
 * caller's request** — the actions resolve it from the row. The composite foreign keys back the same
 * boundary at the database (`@@unique([id, workspaceId])`), so a query missing the scope is a bug in
 * one layer rather than a hole in two.
 */

/**
 * Runs the prospective row through `ZEmbeddedData` before it reaches the database.
 *
 * This is what keeps one definition of a valid field. `ZEmbeddedData` already refuses a key outside
 * the safe-identifier charset or on the reserved list, a default whose runtime type disagrees with
 * `dataType`, `locked` on anything but an ingested field, a computed field typed `boolean` or
 * `date`, and a `source` of `reserved`. Restating any of that here would mean two rules to keep in
 * step, and the one that drifts is the one nobody reads.
 *
 * The issue message is forwarded verbatim: the editor renders it, and "Key is reserved" is more use
 * than "invalid input". `storedKey` is the key an existing row already holds: an update keeps it
 * even if it has since become reserved (see `getEmbeddedDataRowIssues`).
 */
const assertValidRow = (candidate: unknown, storedKey: string | null = null): void => {
  const [issue] = getEmbeddedDataRowIssues(candidate, storedKey);
  if (issue) throw new InvalidInputError(issue.message);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The ids a survey's structure claims: its blocks, the questions inside them, and its endings. */
const structureIdsOf = (blocks: readonly unknown[], endings: readonly unknown[]): string[] => {
  const idOf = (value: unknown): string[] =>
    isRecord(value) && typeof value.id === "string" ? [value.id] : [];
  const elementsOf = (block: unknown): unknown[] =>
    isRecord(block) && Array.isArray(block.elements) ? block.elements : [];

  return [...blocks.flatMap(idOf), ...blocks.flatMap(elementsOf).flatMap(idOf), ...endings.flatMap(idOf)];
};

/**
 * The workspace's library, each row with the number of surveys linking it.
 *
 * `key: { not: null }` is the whole definition of "shared", so a local row can never reach the
 * manager page. Ordered by `key` because that is the column the list is read by, and the unique
 * index on `[workspaceId, key]` already sorts it.
 */
export const getSharedEmbeddedData = reactCache(
  async (workspaceId: string): Promise<TSharedEmbeddedDataListItem[]> => {
    const rows = await prisma.embeddedData.findMany({
      where: { workspaceId, key: { not: null } },
      select: { ...SELECT_SHARED_FIELD, _count: { select: { surveyLinks: true } } },
      orderBy: { key: "asc" },
    });

    return rows.map(({ _count, ...row }) => ({ ...asSharedField(row), surveyCount: _count.surveyLinks }));
  }
);

type TNamedSurveyRow = { embeddedDataId: string; surveyId: string; visibleCount: number };

/**
 * For each library field, the first `EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS` of the given surveys that link it,
 * in the order given, and how many of them do. Raw SQL because Prisma applies a per-field `take` in memory,
 * after loading every link.
 */
const queryNamedSurveys = (workspaceId: string, surveyIds: string[]): Promise<TNamedSurveyRow[]> =>
  prisma.$queryRaw<TNamedSurveyRow[]>`
    SELECT ranked."embeddedDataId", ranked."surveyId", ranked."visibleCount"
    FROM (
      SELECT
        link."embeddedDataId",
        link."surveyId",
        (count(*) OVER (PARTITION BY link."embeddedDataId"))::int AS "visibleCount",
        row_number() OVER (PARTITION BY link."embeddedDataId" ORDER BY visible.position) AS rank
      FROM unnest(${surveyIds}::text[]) WITH ORDINALITY AS visible(id, position)
      JOIN "SurveyEmbeddedData" link ON link."surveyId" = visible.id AND link."workspaceId" = ${workspaceId}
      JOIN "EmbeddedData" field ON field.id = link."embeddedDataId" AND field.key IS NOT NULL
    ) AS ranked
    WHERE ranked.rank <= ${EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS}::int
    ORDER BY ranked."embeddedDataId", ranked.rank
  `;

/**
 * The workspace's library with each field's usage, in four statements however many fields there are.
 *
 * Named and counted by the same rule as {@link getEmbeddedDataUsage}, except that at most
 * `EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS` surveys are named per field; all of them are counted, so a cut-off
 * list never passes its missing names off as hidden surveys.
 *
 * The visibility rule runs once, in Prisma; the raw query only sees the ids it let through.
 */
export const getSharedEmbeddedDataWithUsage = async (
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<TSharedEmbeddedDataWithUsage[]> => {
  const inLibrary = { key: { not: null } };
  const [rows, linkCounts, visibleSurveys] = await Promise.all([
    prisma.embeddedData.findMany({
      where: { workspaceId, ...inLibrary },
      select: SELECT_SHARED_FIELD,
      orderBy: { key: "asc" },
    }),
    prisma.surveyEmbeddedData.groupBy({
      by: ["embeddedDataId"],
      where: { workspaceId, embeddedData: inLibrary },
      _count: { _all: true },
    }),
    prisma.survey.findMany({
      where: {
        AND: [visibleSurveyWhere, { workspaceId, embeddedDataLinks: { some: { embeddedData: inLibrary } } }],
      },
      select: { id: true, name: true, status: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  const namedRows = await queryNamedSurveys(
    workspaceId,
    visibleSurveys.map(({ id }) => id)
  );

  const linkCountById = new Map(linkCounts.map((group) => [group.embeddedDataId, group._count._all]));
  const surveyById = new Map(visibleSurveys.map((survey) => [survey.id, survey]));
  const namedRowsById = Map.groupBy(namedRows, ({ embeddedDataId }) => embeddedDataId);

  return rows.map((row) => {
    const named = namedRowsById.get(row.id) ?? [];
    const surveyCount = linkCountById.get(row.id) ?? 0;
    return {
      ...asSharedField(row),
      surveyCount,
      surveys: named.flatMap(({ surveyId }) => surveyById.get(surveyId) ?? []),
      hiddenSurveyCount: Math.max(0, surveyCount - (named[0]?.visibleCount ?? 0)),
    };
  });
};

/**
 * The surveys currently linking a field, for the usage popover and for the two refusals that name
 * them. Ordered by name so the popover does not reshuffle between reads.
 *
 * Scoped by `workspaceId` like every other query here, so a caller authorized for one workspace
 * cannot read another's usage by guessing an id. `visibleSurveyWhere` is the reader's survey
 * visibility (`getUserVisibleSurveyWhere`): only those surveys are named, and the rest are counted, so
 * a Restricted survey's name never reaches someone who cannot see it while the total stays exact.
 *
 * Counting the hidden ones is a deliberate exception to the visibility contract's "not countable"
 * (`predicate.ts`, ENG-6811): the library list already shows the total, and a delete has to stay
 * refused, and say why, while any survey links the field, seen or not.
 */
export const getEmbeddedDataUsage = async (
  id: string,
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<TEmbeddedDataUsage> => {
  const [links, total] = await Promise.all([
    prisma.surveyEmbeddedData.findMany({
      where: { embeddedDataId: id, workspaceId, survey: visibleSurveyWhere },
      select: { survey: { select: { id: true, name: true, status: true } } },
      orderBy: { survey: { name: "asc" } },
    }),
    prisma.surveyEmbeddedData.count({ where: { embeddedDataId: id, workspaceId } }),
  ]);

  return {
    surveys: links.map((link) => link.survey),
    hiddenSurveyCount: Math.max(0, total - links.length),
  };
};

/**
 * The workspace owning a row, or null when no row has that id.
 *
 * The one lookup here that is *not* workspace-scoped, and deliberately so: it is what establishes the
 * scope. An action takes a globally unique field id, resolves the workspace from the row itself and
 * authorizes against that, so the caller can never pair someone else's id with a workspace it happens
 * to have access to. It reads nothing but the ownership column — the row the caller is allowed to see
 * is loaded afterwards, by a query that carries the workspace.
 *
 * Local rows answer too: promote starts from one.
 */
export const getEmbeddedDataWorkspaceId = async (id: string): Promise<string | null> => {
  const row = await prisma.embeddedData.findUnique({ where: { id }, select: { workspaceId: true } });

  return row?.workspaceId ?? null;
};

/** One library row, or null when the id names a local row, another workspace's row, or nothing. */
export const getSharedEmbeddedDataById = async (
  id: string,
  workspaceId: string,
  db: Prisma.TransactionClient = prisma
): Promise<TSharedEmbeddedData | null> => {
  const row = await db.embeddedData.findFirst({
    where: { id, workspaceId, key: { not: null } },
    select: SELECT_SHARED_FIELD,
  });

  return row ? asSharedField(row) : null;
};

/**
 * One survey-local row, or null when the id names a shared row, another workspace's row, or nothing.
 *
 * The mirror of {@link getSharedEmbeddedDataById} — `surveyId` where that one reads `key` — and the
 * only way to see a field as it was before a promote, since promoting is what makes it shared.
 *
 * Returns the row unnarrowed, because a local one is the opposite of what `asSharedField` asserts:
 * it has the `surveyId` and not the `key`.
 */
export const getLocalEmbeddedDataById = async (
  id: string,
  workspaceId: string
): Promise<TEmbeddedData | null> =>
  prisma.embeddedData.findFirst({
    where: { id, workspaceId, surveyId: { not: null } },
    select: SELECT_SHARED_FIELD,
  });

/**
 * The workspace a survey belongs to and the field it keeps under `storageKey`, or null when no survey has
 * the id. Not workspace-scoped, for the reason {@link getEmbeddedDataWorkspaceId} is not: it establishes
 * the scope. Call it once the caller is authorized on the survey.
 */
export const getSurveyEmbeddedField = async (
  surveyId: string,
  storageKey: string
): Promise<{ workspaceId: string; field: TSurveyEmbeddedField | null } | null> => {
  const survey = await prisma.survey.findUnique({
    where: { id: surveyId },
    select: {
      workspaceId: true,
      embeddedDataLinks: {
        where: { storageKey },
        select: { embeddedData: { select: { id: true, key: true } } },
      },
    },
  });
  if (!survey) return null;

  const field = survey.embeddedDataLinks.at(0)?.embeddedData;
  return {
    workspaceId: survey.workspaceId,
    field: field ? { id: field.id, libraryKey: field.key } : null,
  };
};

/** {@link getSharedEmbeddedDataById}, refusing rather than returning null. */
const requireSharedField = async (
  id: string,
  workspaceId: string,
  db: Prisma.TransactionClient = prisma
): Promise<TSharedEmbeddedData> => {
  const existing = await getSharedEmbeddedDataById(id, workspaceId, db);
  if (!existing) throw new ResourceNotFoundError("embeddedData", id);
  return existing;
};

/**
 * {@link requireSharedField}, holding the row until `tx` ends, so an edit merges into what is stored and
 * not into what another edit is replacing. `FOR NO KEY UPDATE` rather than `FOR UPDATE`: a survey save
 * linking the field takes a key-share lock on it, and need not wait.
 */
const lockSharedField = async (
  tx: Prisma.TransactionClient,
  id: string,
  workspaceId: string
): Promise<TSharedEmbeddedData> => {
  await tx.$queryRaw`
    SELECT 1 FROM "EmbeddedData" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} FOR NO KEY UPDATE`;
  return requireSharedField(id, workspaceId, tx);
};

/**
 * Adds a field to the workspace library.
 *
 * `surveyId: null` is not a default anyone may override — it is the other half of what makes the row
 * shared, and `ZEmbeddedData` refuses a row that sets both it and `key`.
 */
export const createSharedEmbeddedData = async (
  workspaceId: string,
  input: TCreateSharedEmbeddedDataInput
): Promise<TSharedEmbeddedData> => {
  await assertNewReleaseWorkEnabled();
  const row = newLibraryRow(workspaceId, input);
  assertValidRow(row);

  try {
    return await withLibraryLock(workspaceId, async (tx) => {
      const created = await tx.embeddedData.create({
        data: toCreateData(row),
        select: SELECT_SHARED_FIELD,
      });
      await assertLibraryWithinCap(tx, workspaceId);
      return asSharedField(created);
    });
  } catch (error) {
    // In practice the only unique index a fresh row can violate: the other two are on `id`, which
    // was just minted.
    if (isUniqueConstraintError(error)) throw new EmbeddedDataKeyConflictError();
    throw error;
  }
};

/**
 * Edits a library field.
 *
 * `key` and `source` are not editable, and that is a storage constraint rather than a policy: a
 * survey addresses a field's value by `storageKey`, whose shape follows the source, so changing
 * either would leave every linked survey reading an address that no longer holds the value.
 *
 * `dataType` is editable, but only while nothing has been collected under it. A field typed `number`
 * that becomes `string` reinterprets every value already stored against it, so the change is refused
 * as long as any linked survey has a response — unless the caller has seen that list and says to go
 * ahead (`acknowledgeExistingResponses`), which is the confirmation dialog on the manager page.
 * Re-declaring the same `dataType` is not a change and is never refused.
 *
 * The merged row goes back through `ZEmbeddedData`, so a patch cannot reach a combination a create
 * would have rejected — clearing a `boolean` field's default to a string, say, or locking a computed
 * one. The row is locked from the read to the write, so of two edits at once the second merges into the
 * first instead of writing the old values back.
 */
export const updateSharedEmbeddedData = async (
  id: string,
  workspaceId: string,
  patch: TUpdateSharedEmbeddedDataInput,
  options: Readonly<{
    resolveVisibleSurveyWhere: TResolveVisibleSurveyWhere;
    acknowledgeExistingResponses?: boolean;
  }>
): Promise<TSharedEmbeddedData> => {
  await assertNewReleaseWorkEnabled();
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await lockSharedField(tx, id, workspaceId);

    const merged = candidateRow({
      ...existing,
      name: patch.name ?? existing.name,
      description: patch.description === undefined ? existing.description : (patch.description ?? null),
      dataType: patch.dataType ?? existing.dataType,
      defaultValue: patch.defaultValue === undefined ? existing.defaultValue : patch.defaultValue,
      locked: patch.locked ?? existing.locked,
    });
    assertValidRow(merged, existing.key);

    if (merged.dataType !== existing.dataType && !options.acknowledgeExistingResponses) {
      if (await hasResponsesUnderField(tx, id, workspaceId)) return null;
    }

    return tx.embeddedData.update({
      where: { id, workspaceId },
      data: {
        name: merged.name,
        description: merged.description,
        dataType: merged.dataType,
        defaultValue: toStoredDefaultValue(merged.defaultValue),
        locked: merged.locked,
      },
      select: SELECT_SHARED_FIELD,
    });
  });
  if (updated) return asSharedField(updated);

  // Named once the lock is released: resolving what the caller may see asks the authorization service.
  throw new EmbeddedDataInUseError(
    "Cannot change the data type of a field that already has responses",
    await getEmbeddedDataUsage(id, workspaceId, await options.resolveVisibleSurveyWhere())
  );
};

/**
 * Whether any survey linking the field holds a response, which is what refuses a `dataType` change.
 *
 * Existence, not a count: one response is enough to refuse, and `Response` is the largest table in
 * the product.
 */
const hasResponsesUnderField = async (
  tx: Prisma.TransactionClient,
  id: string,
  workspaceId: string
): Promise<boolean> => {
  const links = await tx.surveyEmbeddedData.findMany({
    where: { embeddedDataId: id, workspaceId },
    select: { surveyId: true },
  });
  if (links.length === 0) return false;

  const response = await tx.response.findFirst({
    where: { surveyId: { in: links.map((link) => link.surveyId) } },
    select: { id: true },
  });
  return response !== null;
};

/**
 * Removes a field from the library, but only while nothing links it.
 *
 * The refusal is the point. `SurveyEmbeddedData` cascades on `embeddedDataId`, so deleting a linked
 * field would silently strip it from every survey that uses it — the responses already stored under
 * its `storageKey` would stay, addressed by a definition that no longer exists. Same guard, and same
 * reason, as `deleteSegment`.
 */
export const deleteSharedEmbeddedData = async (
  id: string,
  workspaceId: string,
  resolveVisibleSurveyWhere: TResolveVisibleSurveyWhere
): Promise<TSharedEmbeddedData> => {
  await assertNewReleaseWorkEnabled();
  const existing = await requireSharedField(id, workspaceId);

  // Refused on every link, seen or not: a survey hidden from the caller still loses the field. The
  // surveys are named only once the refusal is certain, so an unused field costs one count.
  const linkCount = await prisma.surveyEmbeddedData.count({ where: { embeddedDataId: id, workspaceId } });
  if (linkCount > 0) {
    // Re-read rather than trusting the count: a link removed in between must not refuse with an empty list.
    const usage = await getEmbeddedDataUsage(id, workspaceId, await resolveVisibleSurveyWhere());
    if (getEmbeddedDataUsageTotal(usage) > 0) {
      throw new EmbeddedDataInUseError("Cannot delete a field that is used by a survey", usage);
    }
  }

  try {
    await prisma.embeddedData.delete({ where: { id, workspaceId } });
  } catch (error) {
    // Deleted by someone else since the read above.
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("embeddedData", id);
    }
    throw error;
  }

  return existing;
};

/**
 * A shared computed field answers to its key in the derived legacy `variables`, where names must be
 * unique. A key equal to another computed field's name in the same survey would make every later v1
 * or v3 write of that survey fail validation, so it is refused here instead.
 */
const assertKeyFitsSurvey = async (
  field: { id: string; surveyId: string; dataType: TEmbeddedData["dataType"] },
  workspaceId: string,
  key: string
): Promise<void> => {
  const clash = await prisma.surveyEmbeddedData.findFirst({
    where: {
      workspaceId,
      surveyId: field.surveyId,
      embeddedDataId: { not: field.id },
      embeddedData: {
        source: "computed",
        OR: [{ key }, { key: null, name: key }],
      },
    },
    select: { id: true },
  });
  if (clash) {
    throw new InvalidInputError("Key matches the name of another variable in this survey");
  }

  // The key also joins the one namespace v3 checks a stored survey against, case-insensitively:
  // the other fields' storage keys (a passed-in field's is its name) and the ids of blocks,
  // questions and endings. A key one of those already uses makes v3 refuse the stored survey, so
  // every v3 and MCP PATCH of it fails until something is renamed — and v1 and the editor let an
  // existing clash through as grandfathered, so nothing later would catch it.
  const [survey, links] = await Promise.all([
    prisma.survey.findFirst({
      where: { id: field.surveyId, workspaceId },
      select: { blocks: true, endings: true },
    }),
    prisma.surveyEmbeddedData.findMany({
      where: { workspaceId, surveyId: field.surveyId },
      select: { embeddedDataId: true, storageKey: true },
    }),
  ]);
  const loweredKey = key.toLowerCase();
  // A number or string field is also a legacy variable, whose id (the storage key) and name (the key)
  // share that namespace too, so it clashes with itself. A date or true/false field is not one.
  if (
    isLegacySayableComputedType(field.dataType) &&
    links.some((link) => link.embeddedDataId === field.id && link.storageKey.toLowerCase() === loweredKey)
  ) {
    throw new InvalidInputError("Key matches this field's own storage key; choose a different key");
  }
  const taken = [
    ...links.filter((link) => link.embeddedDataId !== field.id).map((link) => link.storageKey),
    ...structureIdsOf(survey?.blocks ?? [], survey?.endings ?? []),
  ];
  if (taken.some((name) => name.toLowerCase() === loweredKey)) {
    throw new InvalidInputError("Key matches a passed-in field, question, block or ending in this survey");
  }
};

/**
 * Moves a survey's local field into the workspace library, keeping it exactly where it is.
 *
 * Only the ownership columns move: `key` is set and `surveyId` cleared, in one update. The survey's
 * link row and its `storageKey` are untouched on purpose — that is what makes promote non-destructive
 * for the survey doing it. Its stored responses keep resolving, because they were never addressed by
 * anything this changes.
 *
 * A key that is already taken answers with the row holding it, so the editor can offer to replace the
 * local field with the library one instead of asking for a different name.
 */
export const promoteEmbeddedDataToShared = async (
  id: string,
  workspaceId: string,
  input: TPromoteEmbeddedDataInput
): Promise<TSharedEmbeddedData> => {
  await assertNewReleaseWorkEnabled();
  const existing = await prisma.embeddedData.findFirst({
    where: { id, workspaceId, surveyId: { not: null } },
    select: SELECT_SHARED_FIELD,
  });
  if (!existing) throw new ResourceNotFoundError("embeddedData", id);

  const promoted = candidateRow({
    ...existing,
    key: input.key,
    description: input.description === undefined ? existing.description : (input.description ?? null),
    surveyId: null,
  });
  assertValidRow(promoted);

  if (existing.source === "computed" && existing.surveyId) {
    await assertKeyFitsSurvey({ ...existing, surveyId: existing.surveyId }, workspaceId, input.key);
  }

  try {
    return await withLibraryLock(workspaceId, async (tx) => {
      const updated = await tx.embeddedData.update({
        // `surveyId: { not: null }` a second time, so the write enforces what the read above checked
        // rather than trusting it to still hold. Two authors promoting the same field would otherwise
        // both pass that read and the later write would land its key and description on a row the
        // earlier one had already shared, with no constraint to catch it.
        where: { id, workspaceId, surveyId: { not: null } },
        data: { key: promoted.key, description: promoted.description, surveyId: null },
        select: SELECT_SHARED_FIELD,
      });
      await assertLibraryWithinCap(tx, workspaceId);

      return asSharedField(updated);
    });
  } catch (error) {
    // Nothing matched the predicate: the row was promoted or deleted between the read and the write.
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("embeddedData", id);
    }

    if (!isUniqueConstraintError(error)) throw error;

    // The id of the row already holding the key, not just the fact of the clash: it is what the
    // editor needs to offer "use the library field instead". A second read rather than a lookup
    // before the write, so the common case stays one statement and the check cannot race the insert.
    const conflicting = await prisma.embeddedData.findUnique({
      where: { workspaceId_key: { workspaceId, key: input.key } },
      select: { id: true },
    });
    throw new EmbeddedDataKeyConflictError(conflicting?.id ?? null);
  }
};
