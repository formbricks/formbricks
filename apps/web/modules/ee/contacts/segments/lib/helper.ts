import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import {
  TBaseFilters,
  TSegment,
  TSegmentFilter,
  TSegmentSurveyInteractionFilter,
} from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { andVisibleSurveys, buildHiddenSurveyWhere } from "@/lib/survey/visibility/predicate";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import {
  collectAddedFilterSurveyIds,
  collectChangedFilterSurveyIds,
  collectSegmentFilterSurveyIds,
  findBlockedHiddenFilterIds,
  findUnchangedSurveyFilterIds,
  restoreHiddenSurveyIds,
} from "@/modules/ee/contacts/segments/lib/filter-survey-ids";
import {
  PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE,
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
  lockedSegmentRuleChangedMessage,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  getOtherWorkspaceSurveyIds,
  getRestrictedSurveyIds,
  getSegmentInWorkspace,
  getSegmentsByIds,
  getVisibleFilterSurveyIds,
  hasReachablePrivateSegment,
  isNestedByAnotherSegment,
  lockSegmentsNestingSegmentInItsScope,
} from "@/modules/ee/contacts/segments/lib/segments";
import {
  SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE,
  isResourceFilter,
} from "@/modules/ee/contacts/segments/lib/utils";
import {
  type TSegmentWorkspaceScope,
  whereSegmentsOfWorkspace,
  whereWorkspaceInScope,
  workspaceIdsOfScope,
} from "./segment-scope";

/**
 * Collects the segment ids a parsed filter tree references, at any depth. Iterative: this also runs on
 * stored rows, whose shape only the write path bounded.
 */
const collectReferencedSegmentIds = (filters: TBaseFilters, found: Set<string> = new Set()): Set<string> => {
  // A queue, not a stack: ids come back in tree order, so batched reads and error messages are stable.
  // `for...of` reads the live length, so children appended while iterating are visited too.
  const pending: unknown[] = [filters];
  for (const current of pending) {
    if (Array.isArray(current)) {
      for (const node of current) pending.push(node);
      continue;
    }
    if (!current || typeof current !== "object") continue;
    const { root, resource } = current as {
      root?: { type?: unknown; segmentId?: unknown };
      resource?: unknown;
    };
    if (root?.type === "segment" && typeof root.segmentId === "string") {
      found.add(root.segmentId);
    } else if (resource) {
      pending.push(resource);
    }
  }
  return found;
};

/**
 * ENG-7269: the segment ids a raw filter tree nests, by the same definition the database uses to find a
 * segment's nesters (`NESTS_SEGMENT_PATH` in segments.ts): any object, at any depth, with
 * `type: "segment"` and a string `segmentId`. A draft save stores its tree unchecked, so a malformed node
 * still counts; checking writes by any narrower rule would let one through that the database then treats
 * as a nesting. Iterative; callers bound the tree first (`getSegmentFilterTreeBoundsViolation`).
 */
export const collectNestedSegmentIds = (tree: unknown): Set<string> => {
  const found = new Set<string>();
  const pending: unknown[] = [tree];
  for (const current of pending) {
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    if (!current || typeof current !== "object") continue;
    const node = current as Record<string, unknown>;
    if (node.type === "segment" && typeof node.segmentId === "string") found.add(node.segmentId);
    for (const value of Object.values(node)) pending.push(value);
  }
  return found;
};

/** The refusal for a filter tree that nests a survey's private targeting segment (ENG-7269). */
export const PRIVATE_SEGMENT_NESTED_MESSAGE = "A segment filter can't use a survey's own targeting segment";

/**
 * ENG-7269: refuses a change to a private segment's filters while another segment nests it. New nestings of
 * a private segment are refused, but data written before that rule can hold one, and the private segment's
 * own survey save (with `survey.write` on that survey alone) would then change the nesting surveys' audience.
 * The nesting set can only shrink now, so a read before the write is not a race an attacker can start.
 * @throws {InvalidInputError} When another segment of its directory nests `segmentId`
 */
export const assertPrivateSegmentNotNestedElsewhere = async (segmentId: string): Promise<void> => {
  if (await isNestedByAnotherSegment(segmentId)) {
    throw new InvalidInputError(PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE);
  }
};

/**
 * ENG-7269: refuses a write that adds a `segment` filter naming a private segment. A private segment is one
 * survey's own targeting, written by that survey's save with `survey.write` on that survey alone; nested in
 * another segment, that save would change the audience of every survey on the nesting segment.
 *
 * Any private segment that shares, or can come to share, a contact directory with the segment being written
 * counts, whichever workspace's survey it targets (`hasReachablePrivateSegment`, ENG-7756). Only references
 * the write adds are checked, against `storedFilters` (the tree being replaced, or none for a new one), so a
 * tree that already holds such a reference stays saveable. Takes a raw tree: the survey draft path checks
 * one that can fail the schema. One query for every added reference.
 *
 * `directoryId` is the directory the write lands in (`null`: the segment stays in a workspace with no
 * directory), so the guard and the write can't read different ones: every caller passes the directory its
 * write uses. The edit passes the segment's own, which an update can't change, and the copy the source's,
 * which it writes under; the survey create and copy pass the one they write their segment into; the survey
 * save passes the workspace's, where the write's own `where` keeps it safe: a workspace that joined another
 * directory since had its segments here released (`releaseOtherDirectoryRows` clears their `workspaceId`),
 * so the save matches no row, and one that is only directoryless is covered by the guard's no-directory case
 * in `hasReachablePrivateSegment`.
 *
 * Read before the write, not in its transaction, and no race lets a reference through: a segment's directory
 * never changes except by the adopting write the guard counts, a shared segment is never made private
 * (`assertPrivateSegmentKeepsOwnSurvey`), a private segment is only ever made with a fresh id, and the
 * segment service takes the workspace's directory lock with the directory the guard checked expected, so a
 * workspace that joined another one since is refused rather than written unchecked. So an id that passed
 * can't name a private segment the nesting segment can reach by the time it lands.
 * @throws {InvalidInputError} When an added reference names a private segment
 */
export const assertNoAddedPrivateSegmentReferences = async (
  filters: unknown,
  storedFilters: unknown,
  workspaceId: string,
  directoryId: string | null,
  client?: Prisma.TransactionClient
): Promise<void> => {
  const stored = collectNestedSegmentIds(storedFilters);
  // An id that can't be a segment's names no stored row, so it nests nothing.
  const added = [...collectNestedSegmentIds(filters)].filter(
    (id) => !stored.has(id) && ZId.safeParse(id).success
  );
  if (added.length === 0) return;

  // ENG-7756: not only the private segments the workspace sees: another workspace's is its survey's
  // targeting all the same. The refusal doesn't say whose segment it is.
  if (await hasReachablePrivateSegment(added, workspaceId, directoryId, client)) {
    throw new InvalidInputError(PRIVATE_SEGMENT_NESTED_MESSAGE);
  }
};

/**
 * Checks that no segment named in `segmentIds` refers back to `segmentId`, directly or through its stored
 * filters. Each level's references are read in one query, and each segment is walked once: a chain or a
 * cycle among other segments ends, while a reference back to `segmentId` is refused at any depth.
 *
 * Takes ids rather than a tree so the survey draft path can check a raw, schema-failing tree with it.
 * @throws {InvalidInputError} When a recursive segment filter is detected
 */
export const checkReferencedSegmentsForRecursion = async (
  segmentIds: Iterable<string>,
  segmentId: string,
  workspaceId: string,
  client?: Prisma.TransactionClient
): Promise<void> => {
  const visited = new Set<string>();
  let level = new Set(segmentIds);

  while (level.size > 0) {
    if (level.has(segmentId)) {
      throw new InvalidInputError("Recursive segment filter is not allowed");
    }

    const toRead = [...level].filter((id) => !visited.has(id));
    if (toRead.length === 0) return;
    for (const id of toRead) visited.add(id);

    const referencedSegments = await getSegmentsByIds(toRead, workspaceId, client);
    const filtersById = new Map(referencedSegments.map((segment) => [segment.id, segment.filters]));
    // A segment named by a filter can be deleted after the filter was saved. Ignore the dangling id, as
    // main did: a survey must stay saveable after one of its targeting segments is deleted.

    level = new Set(
      toRead.flatMap((id) => {
        const filters = filtersById.get(id);
        return filters ? [...collectReferencedSegmentIds(filters)] : [];
      })
    );
  }
};

const SEGMENT_NESTING_LOCK_PREFIX = "segment-nesting:";

/**
 * ENG-7746: serializes the filter edits of a contact directory that nest a segment, so a recursion check
 * run after this lock reads every such edit committed before it. Row locks only order edits that share a
 * segment: two edits closing a longer cycle (S1 nests S2 while S3 nests S4, with S2→S3 and S4→S1 stored)
 * touch disjoint rows, and each check would read the other's old filters. Take it first in the
 * transaction, before any row lock, so it never waits while holding one. A filter tree nesting no segment
 * can't close a cycle and skips it. `scopeId` is the directory, or the workspace of a segment that has none
 * (only segments of its workspace can nest it then).
 */
export const lockSegmentNestingInDirectory = async (
  tx: Prisma.TransactionClient,
  scopeId: string,
  filters: TBaseFilters
): Promise<void> => {
  if (collectReferencedSegmentIds(filters).size === 0) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SEGMENT_NESTING_LOCK_PREFIX + scopeId}))`;
};

/**
 * ENG-7746: the locks a segment filter edit takes before its recursion check, in the order a v3 edit takes
 * them (`app/api/v3/segments/lib/segment-operations.ts`): the directory's nesting lock
 * ({@link lockSegmentNestingInDirectory}), the segment `FOR UPDATE`, the segments that directly nest it
 * `FOR UPDATE` (ENG-7797), then the segments its filters nest `FOR KEY SHARE`, in id order. With the
 * check run after them, two edits that together close a cycle never both commit.
 */
export const lockSegmentForFilterEdit = async (
  tx: Prisma.TransactionClient,
  { segmentId, scopeId, filters }: { segmentId: string; scopeId: string; filters: TBaseFilters }
): Promise<void> => {
  await lockSegmentNestingInDirectory(tx, scopeId, filters);
  await tx.$queryRaw`SELECT "id" FROM "Segment" WHERE "id" = ${segmentId} FOR UPDATE`;
  // ENG-7797: a survey attached to a segment nesting this one waits for the edit, so the caller's
  // re-check of the surveys it targets through nesting, run after these locks, sees every one.
  await lockSegmentsNestingSegmentInItsScope(tx, segmentId);
  // The array only selects the rows; the statement's own `ORDER BY "id"` is what takes the locks in one
  // order for every writer, so its order here is irrelevant.
  const nested = [...collectReferencedSegmentIds(filters)].filter((id) => id !== segmentId);
  if (nested.length > 0) {
    await tx.$queryRaw`
      SELECT "id" FROM "Segment" WHERE "id" = ANY(${nested}::TEXT[]) ORDER BY "id" FOR KEY SHARE`;
  }
};

/**
 * Checks if a segment filter contains a recursive reference to itself
 * @param filters - The filters to check for recursive references
 * @param segmentId - The ID of the segment being checked
 * @param client - The transaction to read the nested segments in; a write re-checks there, under its locks
 * @throws {InvalidInputError} When a recursive segment filter is detected
 */
export const checkForRecursiveSegmentFilter = async (
  filters: TBaseFilters,
  segmentId: string,
  workspaceId: string,
  client?: Prisma.TransactionClient
) => {
  await checkReferencedSegmentsForRecursion(
    collectReferencedSegmentIds(filters),
    segmentId,
    workspaceId,
    client
  );
};

/**
 * Collects all surveyIds referenced by "specific" scope survey-interaction filters in the (nested)
 * filter tree. Filters scoped to "any" survey contribute no ids (they only read workspace-visible
 * surveys), and nested segment filters are not followed: `segmentFiltersReadHiddenSurvey` does (ENG-6870).
 */
export const collectSurveyIdsFromSegmentFilters = (filters: TBaseFilters): string[] => {
  const surveyIds: string[] = [];

  for (const filter of filters) {
    const { resource } = filter;
    if (isResourceFilter(resource)) {
      if (resource.root.type === "surveyInteraction") {
        const { value } = resource as TSegmentSurveyInteractionFilter;
        if (value.surveyScope === "specific") {
          surveyIds.push(...value.surveyIds);
        }
      }
    } else {
      surveyIds.push(...collectSurveyIdsFromSegmentFilters(resource));
    }
  }

  return surveyIds;
};

/**
 * Ensures every id in `surveyIds` is a survey of `workspaceScope` (one workspace, or several of one
 * directory: `TSegmentWorkspaceScope`) that `visibleSurveyWhere` admits (the
 * caller's visibility predicate, `getUserVisibleSurveyWhere`), in bounded batches — one query per
 * batch, never one per survey. A caller that has already passed `workspace.write` on that workspace and
 * is admitted here holds `survey.write` on each of them: the predicate admits a workspace-visible survey,
 * the owner's own restricted or pending one, or any survey for an organization owner/manager — the three
 * arms of `survey#write` (ENG-3282). An id it does not admit is rejected exactly like an unknown one.
 * @throws {InvalidInputError} When a survey is not found in the workspace or not visible to the caller
 */
const findSurveysInWorkspace = (
  surveyIds: ReadonlyArray<string>,
  workspaceScope: TSegmentWorkspaceScope,
  visibleSurveyWhere: Prisma.SurveyWhereInput
) =>
  prisma.survey.findMany({
    where: {
      id: { in: [...surveyIds] },
      workspaceId: whereWorkspaceInScope(workspaceScope),
      ...andVisibleSurveys(visibleSurveyWhere),
    },
    select: { id: true },
  });

export const assertSurveysInWorkspace = async (
  surveyIds: ReadonlyArray<string>,
  workspaceScope: TSegmentWorkspaceScope,
  visibleSurveyWhere: Prisma.SurveyWhereInput = {}
) => {
  const uniqueIds = Array.from(new Set(surveyIds));

  for (let i = 0; i < uniqueIds.length; i += SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE) {
    const batch = uniqueIds.slice(i, i + SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE);
    // Sequential on purpose: the first missing id rejects before any further query runs.
    const foundSurveys = await findSurveysInWorkspace(batch, workspaceScope, visibleSurveyWhere); // NOSONAR

    const foundIds = new Set(foundSurveys.map((survey) => survey.id));
    const missingId = batch.find((id) => !foundIds.has(id));

    if (missingId) {
      throw new InvalidInputError(`Survey not found in workspace: ${missingId}`);
    }
  }
};

/**
 * Ensures every survey referenced by a "specific" survey-interaction filter belongs to the given
 * workspace. This is the tenancy guard for interaction filters — the runtime evaluation query is
 * already workspace-scoped, but we reject unknown/foreign ids at write time to avoid persisting
 * dead references. The deduplicated ids are looked up in bounded batches, sequentially: each batch
 * is checked before the next query runs, so the first missing id (in collection order) still
 * rejects, and no further queries are issued after a rejection. Callers pass ZSegmentFilters-parsed
 * trees, so the total is already capped (MAX_SEGMENT_SURVEY_INTERACTION_IDS_PER_TREE — a handful of
 * batches at most); the chunking is defense in depth for each query's parameter payload and for any
 * future caller that skips the parse.
 * @throws {InvalidInputError} When a referenced survey is not found in the workspace
 */
export const assertSurveyInteractionSurveyIds = (
  filters: TBaseFilters,
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput = {}
) => assertSurveysInWorkspace(collectSurveyIdsFromSegmentFilters(filters), workspaceId, visibleSurveyWhere);

/**
 * Which of `surveyIds` a segment the scope reaches already names: its directory's shared segments and the
 * scope's own private ones (`whereSegmentsOfWorkspace`, for each workspace of the scope).
 */
const getSurveyIdsNamedBySegmentsOfWorkspace = async (
  workspaceScope: TSegmentWorkspaceScope,
  surveyIds: string[]
): Promise<Set<string>> => {
  const directory = await getWorkspaceContactDirectory(workspaceIdsOfScope(workspaceScope)[0]);
  if (!directory) return new Set();
  const segments: { filters: TBaseFilters }[] = await prisma.segment.findMany({
    where: {
      directoryId: directory.id,
      OR: [{ isPrivate: false }, { workspaceId: whereWorkspaceInScope(workspaceScope) }],
    },
    select: { filters: true },
  });
  const named = new Set(segments.flatMap(({ filters }) => collectSegmentFilterSurveyIds(filters)));
  return new Set(surveyIds.filter((surveyId) => named.has(surveyId)));
};

/**
 * `assertSurveyInteractionSurveyIds` for a new segment, whose filters may be copied from a segment the
 * workspace reaches ("Save as new segment", decision 24). Like an edit, an id copied that way may name a
 * survey of another workspace on the directory and stays; any other id must be a survey of `workspaceId`
 * the caller sees. A survey outside the directory is never allowed.
 * @throws {InvalidInputError} When a survey is neither copied nor found in the workspace for the caller
 */
export const assertNewSegmentSurveyInteractionSurveyIds = async (
  filters: TBaseFilters,
  workspaceScope: TSegmentWorkspaceScope,
  visibleSurveyWhere: Prisma.SurveyWhereInput = {}
) => {
  const surveyIds = collectSurveyIdsFromSegmentFilters(filters);
  const otherWorkspaceIds = await getOtherWorkspaceSurveyIds(
    workspaceScope,
    surveyIds.filter((surveyId) => ZId.safeParse(surveyId).success)
  );
  const copiedIds =
    otherWorkspaceIds.length > 0
      ? await getSurveyIdsNamedBySegmentsOfWorkspace(workspaceScope, otherWorkspaceIds)
      : new Set<string>();
  return assertSurveysInWorkspace(
    surveyIds.filter((surveyId) => !copiedIds.has(surveyId)),
    workspaceScope,
    visibleSurveyWhere
  );
};

/**
 * `assertSurveyInteractionSurveyIds` for an edit of a stored tree: only the ids the edit adds must be
 * surveys of `workspaceId` the caller sees. A shared segment is edited from every workspace of its
 * directory (decision 24), so a stored id can name a survey of another workspace; it was checked when it
 * was added there, and it stays.
 * @throws {InvalidInputError} When an added survey is not found in the workspace or not visible to the caller
 */
export const assertAddedSurveyInteractionSurveyIds = (
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  workspaceScope: TSegmentWorkspaceScope,
  visibleSurveyWhere: Prisma.SurveyWhereInput = {}
) => {
  const storedIds = new Set(collectSegmentFilterSurveyIds(storedFilters));
  const addedIds = collectSurveyIdsFromSegmentFilters(filters).filter((surveyId) => !storedIds.has(surveyId));
  return assertSurveysInWorkspace(addedIds, workspaceScope, visibleSurveyWhere);
};

/**
 * `filters` as saved, with the stored survey ids this caller may not see put back into the filters
 * they came from (see `restoreHiddenSurveyIds`). A survey of another workspace on the directory the caller
 * may see is not hidden: the editor shows it as "Survey in another workspace" (decision 24), so removing
 * it there sticks.
 * `workspaceScope` is the workspaces whose surveys the caller's read showed by visibility (the page's, or
 * every linked workspace a v3 caller can read), so what a read redacted is exactly what is put back.
 */
export const restoreHiddenSegmentSurveyIds = async (
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  workspaceScope: TSegmentWorkspaceScope,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Promise<TBaseFilters> => {
  const storedIds = collectSegmentFilterSurveyIds(storedFilters);
  if (storedIds.length === 0) return filters;
  const workspaceIds = workspaceIdsOfScope(workspaceScope);
  // Every workspace of a scope is on the same directory. The ids a read redacts (`redactSegmentsForViewer`,
  // the v3 segment reads) are exactly the ones this puts back: both ask `getVisibleFilterSurveyIds`.
  const directory = await getWorkspaceContactDirectory(workspaceIds[0]);
  const visibleIds = await getVisibleFilterSurveyIds(storedIds, {
    workspaceIds,
    directoryId: directory?.id ?? null,
    visibleSurveyWhere,
  });
  // ENG-6955, ENG-7539: a rule that holds a hidden survey is locked as a whole: one whose operator, scope,
  // `within` or visible surveys changed, or that was duplicated, cannot take it back. Answered naming the
  // rules. A restored rule is the stored one, so it adds no survey (`getAddedSegmentSurveyIds`).
  const unchanged = findUnchangedSurveyFilterIds(filters, storedFilters, visibleIds);
  const blocked = findBlockedHiddenFilterIds(filters, storedFilters, visibleIds, unchanged);
  if (blocked.length > 0) {
    throw new SegmentRuleRefusedError(lockedSegmentRuleChangedMessage(blocked));
  }
  return restoreHiddenSurveyIds(filters, storedFilters, visibleIds, unchanged);
};

/**
 * ENG-7539: refuses a first-party write (the app's internal segment and survey routes) that newly names a
 * Restricted survey in a segment's survey-interaction filters (`collectAddedFilterSurveyIds`), whoever
 * writes, administrators included. A reference already stored keeps working. The one exception is a
 * survey's own private segment, which may name that survey itself (`ownSurveyIds`). The public v3 survey
 * writes and the MCP targeting tools do not call this. Only surveys the segment's `scope` can name count
 * (`getRestrictedSurveyIds`): a foreign id is left to the write's own checks, so its answer doesn't depend
 * on what it names. Its `directoryId` is read when left out. Draft trees are read defensively.
 * @throws {SegmentRuleRefusedError} When the write adds a Restricted survey
 */
export const assertNoAddedRestrictedSurveyReferences = async (
  filters: unknown,
  storedFilters: unknown,
  {
    ownSurveyIds = [],
    workspaceIds,
    directoryId,
  }: {
    ownSurveyIds?: ReadonlyArray<string>;
    workspaceIds: readonly string[];
    directoryId?: string | null;
  }
): Promise<void> => {
  const own = new Set(ownSurveyIds);
  const added = collectAddedFilterSurveyIds(filters as TBaseFilters, storedFilters as TBaseFilters).filter(
    (surveyId) => !own.has(surveyId)
  );
  if (added.length === 0) return;
  const scopeDirectoryId =
    directoryId === undefined
      ? ((await getWorkspaceContactDirectory(workspaceIds[0]))?.id ?? null)
      : directoryId;
  if ((await getRestrictedSurveyIds(added, { workspaceIds, directoryId: scopeDirectoryId })).length > 0) {
    throw new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
  }
};

/**
 * Every survey id the tree's `specific` survey-interaction filters name, at any depth and through nested
 * segment filters, the way evaluation resolves them (`buildSegmentFilterWhereClause`): a segment is
 * followed once, and a missing one or another directory's reads nothing.
 */
/** The survey ids a `specific` survey-interaction filter names; none for `any` or a half-built node. */
const specificSurveyIdsOf = (resource: TSegmentFilter): string[] => {
  // `any` scope only reads workspace-visible surveys (see `survey-interaction.ts`).
  const { value } = resource as Partial<TSegmentSurveyInteractionFilter>;
  if (value?.surveyScope !== "specific" || !Array.isArray(value.surveyIds)) return [];
  // A value that is not an id can name no survey, and must not reach an id-validated lookup (a draft may
  // have stored one): it reads nothing, like a dangling nested segment.
  return value.surveyIds.filter((surveyId): surveyId is string => ZId.safeParse(surveyId).success);
};

/**
 * The filters of a nested segment as evaluation reads them, or `null` when it reads nothing: a dangling or
 * malformed reference matches nobody, and a segment of another directory than the workspace's is ignored
 * (`buildSegmentFilterWhereClause`).
 */
const getNestedSegmentFilters = async (
  segmentId: string,
  workspaceId: string,
  client?: Prisma.TransactionClient
): Promise<TBaseFilters | null> => {
  try {
    if (!client) return (await getSegmentInWorkspace(segmentId, workspaceId)).filters;
    // In a transaction the read goes through it: the workspace's directory and the segment's scope are
    // the rules `getSegmentInWorkspace` applies, without the pool connection or the request cache.
    const workspace = await client.workspace.findUnique({
      where: { id: workspaceId },
      select: { contactDirectoryId: true },
    });
    // As in `getSegmentInWorkspace`: a segment belongs to a workspace through a directory, so a
    // directoryless workspace reads no nested segment.
    const directoryId = workspace?.contactDirectoryId ?? null;
    if (!directoryId) return null;
    const segment = await client.segment.findFirst({
      where: { id: segmentId, ...whereSegmentsOfWorkspace(workspaceId, directoryId) },
      select: { filters: true },
    });
    return segment ? (segment.filters as TBaseFilters) : null;
  } catch (error) {
    if (error instanceof ResourceNotFoundError || error instanceof ValidationError) return null;
    throw error;
  }
};

const collectReachableSurveyIds = async (
  filters: TBaseFilters,
  workspaceId: string,
  surveyIds: Set<string>,
  visitedSegmentIds: Set<string>,
  includeDirect = true,
  client?: Prisma.TransactionClient
): Promise<void> => {
  // Draft saves skip filter validation (`updateSurveyDraft`), so every node is read defensively: a
  // half-built one names no survey.
  if (!Array.isArray(filters)) return;
  for (const filter of filters) {
    const resource = filter?.resource;
    if (Array.isArray(resource)) {
      await collectReachableSurveyIds(
        resource,
        workspaceId,
        surveyIds,
        visitedSegmentIds,
        includeDirect,
        client
      );
    } else if (resource && isResourceFilter(resource)) {
      await collectFromLeaf(resource, workspaceId, surveyIds, visitedSegmentIds, includeDirect, client);
    }
  }
};

const collectFromLeaf = async (
  resource: TSegmentFilter,
  workspaceId: string,
  surveyIds: Set<string>,
  visitedSegmentIds: Set<string>,
  includeDirect: boolean,
  client?: Prisma.TransactionClient
): Promise<void> => {
  if (resource.root?.type === "surveyInteraction") {
    if (includeDirect) for (const surveyId of specificSurveyIdsOf(resource)) surveyIds.add(surveyId);
    return;
  }
  if (resource.root?.type !== "segment") return;

  const { segmentId } = resource.root;
  if (typeof segmentId !== "string" || visitedSegmentIds.has(segmentId)) return;
  visitedSegmentIds.add(segmentId);

  const nestedFilters = await getNestedSegmentFilters(segmentId, workspaceId, client);
  if (nestedFilters)
    await collectReachableSurveyIds(nestedFilters, workspaceId, surveyIds, visitedSegmentIds, true, client);
};

const findHiddenSurvey = (where: Prisma.SurveyWhereInput, client: Prisma.TransactionClient = prisma) =>
  client.survey.findFirst({ where, select: { id: true } });

/** `collectReachableSurveyIds` from the top of a tree. */
const getReachableSurveyIds = async (
  filters: TBaseFilters,
  workspaceId: string,
  segmentId?: string,
  includeDirect = true,
  client?: Prisma.TransactionClient
): Promise<Set<string>> => {
  const reachable = new Set<string>();
  await collectReachableSurveyIds(
    filters,
    workspaceId,
    reachable,
    new Set(segmentId ? [segmentId] : []),
    includeDirect,
    client
  );
  return reachable;
};

/**
 * Whether any of `surveyIds` is a survey `buildHiddenSurveyWhere` hides from `actor`, in whichever
 * workspace it is. A shared segment can name surveys of the directory's other workspaces, and a filter
 * that names one matches on its responses and displays all the same.
 */
const anySurveyHiddenFrom = async (
  surveyIds: ReadonlyArray<string>,
  hiddenSurveyWhere: Prisma.SurveyWhereInput,
  client?: Prisma.TransactionClient
): Promise<boolean> => {
  for (let i = 0; i < surveyIds.length; i += SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE) {
    const batch = surveyIds.slice(i, i + SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE);
    // Sequential on purpose: the first hidden survey decides, and no further query runs.
    const batchWhere: Prisma.SurveyWhereInput = { id: { in: batch }, AND: [hiddenSurveyWhere] };
    if (await findHiddenSurvey(batchWhere, client)) return true; // NOSONAR
  }
  return false;
};

/**
 * ENG-6870: whether evaluating `filters` would tell `actor` who saw, started or completed a survey hidden
 * from them — that is, whether any survey the tree names, directly or through nested segment filters, is
 * one `buildHiddenSurveyWhere` hides from `actor`. Listing a segment's contacts, or targeting a survey
 * whose responses the actor reads, is only allowed when it is not.
 *
 * An organization owner or manager sees every survey and costs no query. Otherwise it is the nested
 * segment lookups (which `getSegment`'s request cache shares with the evaluation that follows) and one
 * query per batch of ids.
 *
 * @param segmentId - the segment whose filters these are, if saved, so a self-reference is not followed
 */
export const segmentFiltersReadHiddenSurvey = async (
  filters: TBaseFilters,
  workspaceId: string,
  actor: TSurveyActorContext,
  segmentId?: string,
  /** The caller's transaction, when there is one: its reads must not take a second connection. */
  client?: Prisma.TransactionClient
): Promise<boolean> => {
  const hiddenSurveyWhere = buildHiddenSurveyWhere(actor);
  if (!hiddenSurveyWhere) return false;
  const reachable = await getReachableSurveyIds(filters, workspaceId, segmentId, true, client);
  return anySurveyHiddenFrom([...reachable], hiddenSurveyWhere, client);
};

/**
 * ENG-7556: a private segment is its survey's targeting, so its filters are the caller's to read only when
 * they see every survey it is attached to, and at least one. Whether `segment` is private and fails that:
 * attached to a survey `buildHiddenSurveyWhere` hides from `actor`, or to none (an orphan has no survey to
 * vouch for it). The same rule as `getSegments`' scoped read. A shared segment, and an organization owner
 * or manager, cost no query.
 */
export const isPrivateSegmentOfHiddenSurvey = async (
  segment: Pick<TSegment, "isPrivate" | "surveys">,
  actor: TSurveyActorContext,
  client?: Prisma.TransactionClient
): Promise<boolean> => {
  if (!segment.isPrivate) return false;
  const hiddenSurveyWhere = buildHiddenSurveyWhere(actor);
  if (!hiddenSurveyWhere) return false;
  if (segment.surveys.length === 0) return true;
  return anySurveyHiddenFrom(segment.surveys, hiddenSurveyWhere, client);
};

export const SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE =
  "Segment filters reference a survey you don't have access to";

/**
 * `segmentFiltersReadHiddenSurvey` for a write: a caller may only save, attach or copy survey-interaction
 * filters they could evaluate themselves.
 * @throws {InvalidInputError} When the filters read a survey hidden from the caller
 */
export const assertSegmentSurveyFiltersVisible = async (
  filters: TBaseFilters,
  workspaceId: string,
  actor: TSurveyActorContext,
  segmentId?: string,
  client?: Prisma.TransactionClient
): Promise<void> => {
  if (await segmentFiltersReadHiddenSurvey(filters, workspaceId, actor, segmentId, client)) {
    throw new InvalidInputError(SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE);
  }
};

/**
 * Every survey id a set of stored segments reads, nested segments followed, in one walk with one visited
 * set: each segment is read at most once however many of them share a nested chain, so the work is
 * bounded by the workspace's segments rather than by references times chain length.
 */
export const getSurveyIdsReadBySegments = async (
  segments: ReadonlyArray<{ id: string; filters: TBaseFilters }>,
  workspaceId: string
): Promise<Set<string>> => {
  const reachable = new Set<string>();
  const visited = new Set(segments.map((segment) => segment.id));
  for (const segment of segments) {
    // Sequential on purpose: the shared visited set is what keeps the walk linear.
    await collectReachableSurveyIds(segment.filters, workspaceId, reachable, visited); // NOSONAR
  }
  return reachable;
};

/**
 * The survey ids `filters` reads that `storedFilters` did not (ENG-6955). Judged per filter, not by a set
 * difference: every survey a `specific` survey-interaction filter names counts as added unless that filter
 * carries its stored ids over unchanged (`findUnchangedSurveyFilterIds`), so a survey the stored tree also
 * reads elsewhere does not excuse an edited or duplicated filter. Only the surveys reached through nested
 * segments keep the set difference, followed in both trees.
 */
export const getAddedSegmentSurveyIds = async (
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  workspaceId: string,
  segmentId?: string
): Promise<string[]> => {
  const [nextViaSegments, storedViaSegments] = await Promise.all([
    getReachableSurveyIds(filters, workspaceId, segmentId, false),
    getReachableSurveyIds(storedFilters, workspaceId, segmentId, false),
  ]);
  const unchanged = findUnchangedSurveyFilterIds(filters, storedFilters);
  // A value that is not an id can name no survey (a draft may have stored one), as in `specificSurveyIdsOf`.
  const changedIds = collectChangedFilterSurveyIds(filters, unchanged).filter(
    (surveyId) => ZId.safeParse(surveyId).success
  );
  const added = new Set(changedIds);
  for (const surveyId of nextViaSegments) if (!storedViaSegments.has(surveyId)) added.add(surveyId);
  return [...added];
};

/**
 * `assertSegmentSurveyFiltersVisible` for an edit of a tree that is already stored: only the surveys the
 * edit adds — named directly or through a nested segment it adds — must be visible to the caller. A
 * survey the stored tree already read stays, as `restoreHiddenSegmentSurveyIds` keeps it: the caller did
 * not add it, and refusing it would stop them editing anything else in a segment an administrator wrote.
 * @throws {InvalidInputError} When the edit adds a survey hidden from the caller
 */
export const assertAddedSegmentSurveyFiltersVisible = async (
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  workspaceId: string,
  actor: TSurveyActorContext,
  segmentId?: string
): Promise<void> => {
  const hiddenSurveyWhere = buildHiddenSurveyWhere(actor);
  if (!hiddenSurveyWhere) return;
  const added = await getAddedSegmentSurveyIds(filters, storedFilters, workspaceId, segmentId);
  if (await anySurveyHiddenFrom(added, hiddenSurveyWhere)) {
    throw new InvalidInputError(SEGMENT_FILTERS_READ_HIDDEN_SURVEY_MESSAGE);
  }
};
