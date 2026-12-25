import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { type TBaseFilters, type TSegment, ZSegmentFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildWritableSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  assertAddedSegmentSurveyFiltersVisible,
  assertAddedSurveyInteractionSurveyIds,
  assertNewSegmentSurveyInteractionSurveyIds,
  assertNoAddedPrivateSegmentReferences,
  assertSegmentSurveyFiltersVisible,
  checkForRecursiveSegmentFilter,
  restoreHiddenSegmentSurveyIds,
} from "./helper";
import { type TSegmentWorkspaceScope, workspaceIdsOfScope } from "./segment-scope";
import { getExistingWorkspaceSurveyIds, getOtherWorkspaceSurveyIds } from "./segments";

/**
 * The checks a shared-segment write makes on what it stores, shared by every entry point that writes one:
 * the app's internal segment routes, which act from the page's workspace, and the v3 segment operations
 * (ENG-7746), which act through every workspace linked to the directory that the caller may write. Each
 * rule is stated once, here, against a workspace scope (`TSegmentWorkspaceScope`): a v3 write is held to
 * what each workspace of its scope allows, and the app's single workspace is the scope of one.
 *
 * The caller authorizes the scope (write on each workspace, the advanced-targeting licence) before any of
 * these run. Every refusal throws `InvalidInputError`, which the entry points answer 422, except
 * {@link hasUnwritableTargetedSurveys}, which answers whether the caller may make the write at all.
 */

/** ENG-7269: a segment edit refused for a survey it targets that the caller can't edit, which it never names. */
export const TARGETS_UNWRITABLE_SURVEYS_MESSAGE =
  "This segment targets surveys you can't edit, so you can't change it. Copy it to change your own survey's targeting.";

/** Who writes, and through which workspaces. */
export type TSegmentWriteActor = Readonly<{
  /** The workspaces the write acts through, each one the caller holds write on. */
  workspaceScope: TSegmentWorkspaceScope;
  /** The caller in visibility terms (ENG-3282, ENG-6870). */
  actor: TSurveyActorContext;
  /** `buildVisibleSurveyWhere(actor)`: the surveys the caller may see. */
  visibleSurveyWhere: Prisma.SurveyWhereInput;
}>;

/** The message the server actions refused an invalid filter tree with: its first custom issue. */
const invalidFiltersMessage = (issues: { code: string; message: string }[]) =>
  issues.find((issue) => issue.code === "custom")?.message ?? "Invalid filters";

/**
 * ENG-7269: whether any of `surveyIds` (the surveys a segment write targets: the ones it is connected to,
 * and those on segments that nest it) is a survey of the scope the caller can't write. A survey of another
 * workspace on the directory is left out: a writer in any workspace of the directory may edit a shared
 * segment (decision 24). One batched, visibility-scoped lookup; a survey the caller cannot see, one that is
 * gone, or a legacy link to a workspace outside the directory counts as unwritable.
 *
 * Given write on every workspace of the scope, which the caller already passed, `buildWritableSurveyWhere`
 * admits exactly the surveys `survey.write` allows (`write_v2` in `authzed/schema.zed`: workspace-visible,
 * owned, collaborated on at Write, or an admin's), and fewer while a survey's visibility is pending, so it
 * fails closed. A new grant on `write_v2` must be mirrored there, or this check would refuse it.
 */
export const hasUnwritableTargetedSurveys = async (
  surveyIds: ReadonlyArray<string>,
  { workspaceScope, actor }: Pick<TSegmentWriteActor, "actor" | "workspaceScope">,
  /** The write's transaction, for its re-check under its locks (ENG-7797). */
  client?: Prisma.TransactionClient
): Promise<boolean> => {
  if (surveyIds.length === 0) return false;
  // Without a transaction, the lookups use their own default client (and the request cache).
  const through = client ? ([client] as const) : ([] as const);

  const otherWorkspaceSurveyIds = new Set(
    await getOtherWorkspaceSurveyIds(workspaceScope, [...surveyIds], ...through)
  );
  const checked = surveyIds.filter((surveyId) => !otherWorkspaceSurveyIds.has(surveyId));
  if (checked.length === 0) return false;

  const writable = await getExistingWorkspaceSurveyIds(
    workspaceScope,
    checked,
    buildWritableSurveyWhere(actor),
    ...through
  );
  return writable.size < checked.length;
};

/**
 * The checks on a new segment's filters. A survey id copied from a segment the scope reaches may name
 * another workspace's survey on the directory ("Save as new segment", decision 24); every other id must be
 * a survey of the scope the caller sees. The surveys nested segment filters read must be visible to the
 * caller (ENG-6870), and no nested segment may be a survey's private one (ENG-7269).
 */
export const assertNewSegmentFilters = async (
  filters: TBaseFilters,
  {
    workspaceScope,
    actor,
    visibleSurveyWhere,
    directoryId,
    storedFilters = [],
  }: TSegmentWriteActor & {
    /** ENG-7756: the directory the segment is written into, which the create is pinned to. */
    directoryId: string | null;
    /** ENG-7756: a private create's stored tree: only the private references it adds are refused. */
    storedFilters?: TBaseFilters;
  }
): Promise<void> => {
  const nestingWorkspaceId = workspaceIdsOfScope(workspaceScope)[0];
  await assertNewSegmentSurveyInteractionSurveyIds(filters, workspaceScope, visibleSurveyWhere);
  await assertSegmentSurveyFiltersVisible(filters, nestingWorkspaceId, actor);
  await assertNoAddedPrivateSegmentReferences(filters, storedFilters, nestingWorkspaceId, directoryId);
};

/**
 * The filter tree an edit stores. Only the ids the caller added must be surveys of the scope they can see;
 * the stored ones stay (a shared segment can name another workspace's survey), and the stored ones they
 * could not see are put back afterwards, since the caller never held them. `readableWorkspaceScope` is
 * the workspaces whose surveys the caller's read showed by visibility (the scope itself for the app; every
 * linked workspace a v3 caller can read), so what the read redacted is what is put back. The merged tree is
 * what gets stored, so it is the one held to the bounds and checked for recursion.
 */
export const prepareEditedSegmentFilters = async (
  filters: TBaseFilters,
  oldObject: Pick<TSegment, "filters">,
  {
    segmentId,
    workspaceScope,
    readableWorkspaceScope = workspaceScope,
    actor,
    visibleSurveyWhere,
    directoryId,
  }: TSegmentWriteActor & {
    segmentId: string;
    readableWorkspaceScope?: TSegmentWorkspaceScope;
    /**
     * ENG-7756: the segment's own directory, which an update never changes, so the private-segment guard
     * stays true however the workspace's own directory moves before the write.
     */
    directoryId: string | null;
  }
): Promise<TBaseFilters> => {
  const nestingWorkspaceId = workspaceIdsOfScope(workspaceScope)[0];
  await assertAddedSurveyInteractionSurveyIds(filters, oldObject.filters, workspaceScope, visibleSurveyWhere);
  // ENG-6870: and the surveys nested segment filters read, where the edit adds them.
  await assertAddedSegmentSurveyFiltersVisible(
    filters,
    oldObject.filters,
    nestingWorkspaceId,
    actor,
    segmentId
  );
  const merged =
    Object.keys(visibleSurveyWhere).length > 0
      ? await restoreHiddenSegmentSurveyIds(
          filters,
          oldObject.filters,
          readableWorkspaceScope,
          visibleSurveyWhere
        )
      : filters;

  const parsedFilters = ZSegmentFilters.safeParse(merged);
  if (!parsedFilters.success) {
    throw new InvalidInputError(invalidFiltersMessage(parsedFilters.error.issues));
  }
  await checkForRecursiveSegmentFilter(parsedFilters.data, segmentId, nestingWorkspaceId);
  await assertNoAddedPrivateSegmentReferences(
    parsedFilters.data,
    oldObject.filters,
    nestingWorkspaceId,
    directoryId
  );
  return parsedFilters.data;
};
