import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { hasUnfinishedShowConditions } from "@formbricks/types/show-conditions";
import {
  collectDeclaredFieldNames,
  describeDeclaredFieldNameError,
  validateNewDeclaredFieldNames,
} from "@formbricks/types/surveys/declared-field-guard";
import { carryOverCodes } from "@formbricks/types/surveys/fill-missing-codes";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TV3SurveyWriteReport, toV3CustomCssError } from "@/app/api/v3/lib/custom-css";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { getActionClasses, getActionClassesInTransaction } from "@/lib/actionClass/service";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { fillSurveyBlockCodes } from "@/lib/survey/fill-codes";
import { APP_SURVEY_TRIGGER_REQUIRED_MESSAGE } from "@/lib/survey/publish-rule";
import { isOwnPrivateSegment } from "@/lib/survey/segment-ownership";
import { selectSurveyWithCustomCss } from "@/lib/survey/service";
import { stripIsDraftFromBlocks, transformPrismaSurvey } from "@/lib/survey/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  SURVEY_WRITE_TRANSACTION_OPTIONS,
  type TSurveyWriteTransaction,
} from "@/lib/survey/write-transaction";
import { invalidateCustomCssCaches, resolveCustomCssWrite } from "@/modules/custom-css/lib/service";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import { isAppSurveyBlockedFromPublishing } from "@/modules/ee/creatives/lib/survey-publish";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { hasMatrixElement, syncQuotaMatrixConditions } from "@/modules/ee/quotas/lib/quotas";
import { handleTriggerUpdates } from "@/modules/survey/lib/trigger-updates";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { v3DistributionToScalars } from "./distribution";
import {
  type TV3SurveyEmbeddedField,
  V3SurveyEmbeddedFieldsError,
  toLinkedEmbeddedFields,
} from "./embedded-fields";
import { getV3LibraryFieldIdsByKey, resolveV3EmbeddedFieldLibraryKeys } from "./embedded-fields-library";
import { type TV3SurveyLanguageRequest, ensureV3WorkspaceLanguages } from "./languages";
import { type TV3SurveyReportedVisibility, prepareV3SurveyPatchInput } from "./prepare";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import {
  assertV3SurveySegmentTarget,
  detachV3SurveyToOwnSegment,
  lockV3SurveySegmentTarget,
} from "./saved-segment-targeting";
import type { TV3SurveyDocument, TV3SurveyTargetingFilters } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  assertV3OwnSegmentNotNestedElsewhere,
  assertV3SurveyTargetingFilterReferences,
  chargeV3SurveySegmentWrite,
  getV3SurveyTargetingChange,
  setV3SurveySegmentFilters,
} from "./targeting";
import { resolveV3SurveyTriggers } from "./triggers";
import { getV3SurveyIntroducedMediaInvalidParams } from "./validation";
import { NO_VISIBLE_SURVEYS } from "./visibility-context";
import {
  V3SurveyWritePermissionError,
  assertV3SurveyTargetingWritePermission,
  assertV3SurveyWritePermissions,
} from "./write-permissions";

function buildSurveyLanguageUpdate(
  currentSurvey: TSurvey,
  languages: TSurvey["languages"]
): Prisma.SurveyUpdateInput["languages"] {
  const currentLanguageIds = currentSurvey.languages.map((surveyLanguage) => surveyLanguage.language.id);
  const updatedLanguageIds = languages.map((surveyLanguage) => surveyLanguage.language.id);
  const enabledLanguageIds = new Set(
    languages
      .filter((surveyLanguage) => surveyLanguage.enabled)
      .map((surveyLanguage) => surveyLanguage.language.id)
  );
  const defaultLanguageId = languages.find((surveyLanguage) => surveyLanguage.default)?.language.id;

  const languagesToAdd = updatedLanguageIds.filter((languageId) => !currentLanguageIds.includes(languageId));
  const languagesToRemove = currentLanguageIds.filter(
    (languageId) => !updatedLanguageIds.includes(languageId)
  );

  return {
    updateMany: currentLanguageIds.map((languageId) => ({
      where: {
        languageId,
      },
      data: {
        default: languageId === defaultLanguageId,
        enabled: enabledLanguageIds.has(languageId),
      },
    })),
    ...(languagesToAdd.length > 0
      ? {
          create: languagesToAdd.map((languageId) => ({
            languageId,
            default: languageId === defaultLanguageId,
            enabled: enabledLanguageIds.has(languageId),
          })),
        }
      : {}),
    ...(languagesToRemove.length > 0
      ? {
          deleteMany: languagesToRemove.map((languageId) => ({
            languageId,
          })),
        }
      : {}),
  };
}

async function reconcilePersistedV3SurveyPatch({
  survey,
  workspaceId,
}: {
  survey: TSurvey;
  workspaceId: string;
}): Promise<TSurvey> {
  if (!isSurveySchedulingDue(survey)) {
    return survey;
  }

  const reconciliationResult = await reconcileDueSurveySchedules({
    logContext: {
      source: "v3-survey-patch",
      surveyId: survey.id,
      workspaceId,
    },
    surveyId: survey.id,
  });

  if (!reconciliationResult.surveyUpdated) {
    return survey;
  }

  const reconciledSurvey = await prisma.survey.findUnique({
    where: { id: survey.id },
    select: selectSurveyWithCustomCss,
  });

  if (!reconciledSurvey) {
    throw new ResourceNotFoundError("Survey", survey.id);
  }

  return transformPrismaSurvey<TSurvey>(reconciledSurvey);
}

/**
 * The targeting write a patch performs, run in the survey update's transaction: the filters of the
 * survey's own private segment, or (ENG-7746) connecting the survey to a saved segment. Either way the
 * survey update only lands while the survey is still on `expectedSegmentId`, the segment it was read with.
 */
type TV3SurveyTargetingWrite =
  | {
      kind: "filters";
      segmentId: string;
      expectedSegmentId: string;
      filters: TV3SurveyTargetingFilters;
    }
  | {
      kind: "segment";
      segmentId: string;
      directoryId: string;
      expectedSegmentId: string | null;
      /** The survey's own private segment it leaves, deleted once nothing uses or nests it. */
      leavesOwnSegmentId: string | null;
    }
  | {
      /** Leave a segment the survey doesn't own alone for a private segment of its own with `filters`. */
      kind: "detach";
      expectedSegmentId: string;
      filters: TV3SurveyTargetingFilters;
    };

const assertV3SurveySegmentInWorkspaceDirectory = async (
  workspaceId: string,
  segmentId: string,
  tx: Prisma.TransactionClient = prisma
): Promise<void> => {
  const [segment, directoryId] = await Promise.all([
    tx.segment.findUnique({ where: { id: segmentId }, select: { directoryId: true } }),
    getWorkspaceContactDirectoryId(workspaceId),
  ]);
  if (segment?.directoryId && segment.directoryId !== directoryId) {
    throw new V3SurveyReferenceValidationError([
      {
        name: "targeting.filters",
        reason:
          "This survey targets a segment from another contact directory. Reset its targeting in the survey editor before changing filters.",
      },
    ]);
  }
};

/**
 * Apply the app-only distribution onto the survey update `data` (display scalars + the triggers diff)
 * and return the targeting write to perform, if targeting actually changed. Trigger ids are
 * validated first so an invalid id fails before any write. The targeting write is RETURNED rather than
 * executed so the caller can run it in the same transaction as the survey update. Entitlement for
 * changed targeting is gated upstream in `patchV3Survey`.
 */
async function buildV3AppSurveyPatchWrites(params: {
  currentSurvey: TSurvey;
  document: TV3SurveyDocument;
  data: Prisma.SurveyUpdateInput;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  targetingActor: TSurveyActorContext;
  replacesDistribution: boolean;
  transaction: TSurveyWriteTransaction | undefined;
}): Promise<TV3SurveyTargetingWrite | null> {
  const { currentSurvey, document, data, visibleSurveyWhere, replacesDistribution, transaction } = params;
  const distribution = document.distribution;
  if (!distribution) {
    return null;
  }

  const actionClasses = transaction
    ? await getActionClassesInTransaction(transaction.tx, currentSurvey.workspaceId)
    : await getActionClasses(currentSurvey.workspaceId);
  const resolvedTriggers = resolveV3SurveyTriggers(distribution.triggers, actionClasses);

  const { showConditions, ...scalars } = v3DistributionToScalars(distribution);
  Object.assign(data, scalars);
  // The stored conditions were read without a draft's unfinished rows. A patch that does not send
  // `distribution` keeps them while the survey stays a draft. One that sends it, or that takes the
  // survey live, writes what was validated: a live survey must not keep a row that can never pass.
  // A nullable JSON column takes `Prisma.DbNull`, not `null`, to store "no conditions".
  if (replacesDistribution || document.status !== "draft") {
    // Going live without sending `distribution` would write the cleaned copy: an AND group would lose
    // a row and show to more visitors, and a lone unfinished row would show to everyone. The editor
    // refuses to publish in this state, so the API does too.
    if (!replacesDistribution && hasUnfinishedShowConditions(currentSurvey.showConditions)) {
      throw new V3SurveyReferenceValidationError([
        {
          name: "distribution.showConditions",
          reason: "Finish or remove the unfinished show conditions before publishing",
        },
      ]);
    }
    data.showConditions = showConditions ?? Prisma.DbNull;
  }
  data.triggers = handleTriggerUpdates(resolvedTriggers, currentSurvey.triggers, actionClasses);

  const change = getV3SurveyTargetingChange(currentSurvey, document.targeting);
  if (change.kind === "none") {
    return null;
  }
  if (change.kind === "segment") {
    return await buildV3SurveySegmentTargetWrite(
      currentSurvey,
      change.segmentId,
      data,
      params.targetingActor
    );
  }

  const nextFilters = change.filters;
  const segmentId = currentSurvey.segment?.id;
  // App surveys auto-create a private segment; if one is somehow missing we cannot persist the
  // targeting change. Fail loudly instead of returning 200 while silently dropping the filters.
  if (!segmentId) {
    throw new V3SurveyReferenceValidationError([
      {
        name: "targeting.filters",
        reason: "Cannot apply contact targeting: this app survey has no segment to store filters on.",
      },
    ]);
  }

  // A survey whose workspace left the segment's contact directory keeps that segment so it reaches
  // nobody (ADR 0063). Its filters belong to the other directory and must not be rewritten from here.
  await assertV3SurveySegmentInWorkspaceDirectory(currentSurvey.workspaceId, segmentId, transaction?.tx);
  // ENG-7269: only the survey's own private segment carries its targeting. A shared segment is the
  // targeting of every survey on it, so it is written through the segment endpoints, which authorize each
  // of those surveys and audit the segment change — never as a side effect of a survey PATCH. Filters
  // sent to a survey on one move the survey onto a private segment of its own instead (ENG-7746).
  if (!isOwnPrivateSegment(currentSurvey, segmentId)) {
    await chargeV3SurveySegmentWrite(currentSurvey.workspaceId);
    // New filters on a new segment: none of the left segment's references counts as already there.
    await assertV3SurveyTargetingFilterReferences(
      currentSurvey.workspaceId,
      nextFilters,
      visibleSurveyWhere,
      transaction?.tx,
      []
    );
    return { kind: "detach", expectedSegmentId: segmentId, filters: nextFilters };
  }
  // ENG-7269: and no other segment nests it (data from before nesting a private segment was refused).
  await assertV3OwnSegmentNotNestedElsewhere(segmentId, transaction?.tx);

  // Validate attribute-key references on the changed filters before the write (mirrors trigger ids).
  await assertV3SurveyTargetingFilterReferences(
    currentSurvey.workspaceId,
    nextFilters,
    visibleSurveyWhere,
    transaction?.tx,
    currentSurvey.segment?.filters ?? []
  );

  return { kind: "filters", segmentId, expectedSegmentId: segmentId, filters: nextFilters };
}

/**
 * ENG-7746: target the survey at a saved segment of its workspace's contact directory, as "Load segment"
 * does in the app. The checks run here; the connect goes onto the survey update's `data`, and the write
 * repeats the directory and segment checks under locks before it lands.
 */
async function buildV3SurveySegmentTargetWrite(
  currentSurvey: TSurvey,
  segmentId: string,
  data: Prisma.SurveyUpdateInput,
  actor: TSurveyActorContext
): Promise<TV3SurveyTargetingWrite> {
  await chargeV3SurveySegmentWrite(currentSurvey.workspaceId);
  const { directoryId } = await assertV3SurveySegmentTarget({
    workspaceId: currentSurvey.workspaceId,
    segmentId,
    actor,
  });
  data.segment = { connect: { id: segmentId } };
  const currentSegment = currentSurvey.segment;
  return {
    kind: "segment",
    segmentId,
    directoryId,
    expectedSegmentId: currentSegment?.id ?? null,
    leavesOwnSegmentId:
      currentSegment && isOwnPrivateSegment(currentSurvey, currentSegment.id) ? currentSegment.id : null,
  };
}

/**
 * Optimistic-concurrency precondition (ENG-3069): the `updatedAt` the caller last read.
 * Enforced as a compare-and-set in the UPDATE's own `where`, so there is no read-then-write window.
 */
export type TV3SurveyWritePrecondition = { expectedUpdatedAt: Date };

/**
 * ENG-3070: the *stored* survey does not satisfy the v3 document contract, so the request was never
 * evaluated. Distinct from a reference-validation failure because the fix is to repair the survey,
 * not the payload — and because reporting it as `invalid_params` on request paths misattributes it.
 */
export class V3SurveyStoredDocumentError extends Error {
  constructor(readonly invalidParams: InvalidParam[]) {
    super("Stored survey does not satisfy the v3 survey document contract");
    this.name = "V3SurveyStoredDocumentError";
  }
}

export class V3SurveyStaleError extends Error {
  constructor(
    readonly expectedUpdatedAt: Date,
    readonly currentUpdatedAt: Date,
    /** Whether the early read caught it, or the compare-and-set did. Useful for judging real races. */
    readonly detectedAt: "read" | "write"
  ) {
    super("Survey was modified since it was last read");
    this.name = "V3SurveyStaleError";
  }
}

/** The survey was archived between the authorized read and the write. Same 422 as the pre-write guard. */
export class V3SurveyArchivedError extends Error {
  constructor() {
    super("Survey is archived");
    this.name = "V3SurveyArchivedError";
  }
}

/**
 * Throw when the caller's precondition no longer matches the stored survey.
 *
 * Exported because the no-write paths need it too. RFC 9110 evaluates a precondition *before* the
 * method, so an outcome that happens to be a no-op does not excuse a stale caller: reordering blocks
 * into the order they already hold must still fail, or a caller whose view of the survey is out of
 * date gets a 200 that reads as confirmation.
 */
export function assertV3SurveyPrecondition(
  currentSurvey: { updatedAt: Date },
  precondition: TV3SurveyWritePrecondition | undefined
): void {
  if (precondition && currentSurvey.updatedAt.getTime() !== precondition.expectedUpdatedAt.getTime()) {
    throw new V3SurveyStaleError(precondition.expectedUpdatedAt, currentSurvey.updatedAt, "read");
  }
}

/**
 * A P2025 from the survey UPDATE means the row no longer matched its `where`: the survey is gone, it was
 * archived under us, or — under a precondition — it moved on. One cheap re-read tells the three apart.
 * Scoped by workspace even though the caller is already authorized for this id — an unscoped
 * findUnique-by-id is the shape that gets copy-pasted somewhere it is not safe.
 */
async function resolveUpdateMiss(
  currentSurvey: TSurvey,
  precondition: TV3SurveyWritePrecondition | undefined,
  cause: Error,
  expectedSegmentId?: string | null
): Promise<Error> {
  const row = await prisma.survey.findFirst({
    where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
    select: { updatedAt: true, archivedAt: true, segmentId: true },
  });

  if (!row) {
    return new ResourceNotFoundError("Survey", currentSurvey.id);
  }
  if (row.archivedAt) {
    return new V3SurveyArchivedError();
  }
  if (precondition) {
    return new V3SurveyStaleError(precondition.expectedUpdatedAt, row.updatedAt, "write");
  }
  if (expectedSegmentId !== undefined && row.segmentId !== expectedSegmentId) {
    return new V3SurveyTargetingChangedError();
  }

  // Live, unarchived, unconditional — and the UPDATE still missed it. Not a state this code can explain.
  return new DatabaseError(cause.message);
}

/** The visibility a saved segment is checked against when no caller is given: an API key's, which fails closed. */
const NO_TARGETING_ACTOR: TSurveyActorContext = { enforced: true, kind: "apiKey" };

export async function executeV3SurveyPatch(params: {
  currentSurvey: TSurvey;
  document: TV3SurveyDocument;
  languageRequests: TV3SurveyLanguageRequest[];
  requestId?: string;
  precondition?: TV3SurveyWritePrecondition;
  /** The surveys the caller may reference in targeting (ENG-3282). Omitted, nothing is referenceable. */
  visibleSurveyWhere?: Prisma.SurveyWhereInput;
  /** See {@link TPatchV3SurveyOptions.targetingActor}. */
  targetingActor?: TSurveyActorContext;
  /**
   * ENG-3641: the custom CSS to store, already resolved by the shared custom CSS service. Present only
   * when the CSS actually changed; absent leaves the column untouched.
   */
  customCss?: { stored: TCustomCssStored | null };
  /** Whether the request sent `distribution`, which replaces the stored one whole. */
  replacesDistribution?: boolean;
  /** The survey's organization, when the caller already has it; else it is read from the workspace. */
  organizationId?: string;
  /** See {@link TPatchV3SurveyOptions.embeddedFields}. */
  embeddedFields?: TLinkedEmbeddedField[];
  /**
   * ENG-6845: a transaction the caller opened, so the patch lands together with the caller's own writes
   * or not at all. The languages it adds, the survey, its segment filters and Embedded Data rows are
   * written through it, and the References the caller created in it are visible to the checks here.
   * Omitted, the patch opens its own transaction, as it always has.
   */
  transaction?: TSurveyWriteTransaction;
}): Promise<TSurvey> {
  const {
    currentSurvey,
    document,
    languageRequests,
    requestId,
    precondition,
    visibleSurveyWhere = NO_VISIBLE_SURVEYS,
    targetingActor = NO_TARGETING_ACTOR,
    customCss,
    replacesDistribution = false,
    organizationId,
    embeddedFields,
    transaction,
  } = params;
  // Same rule as prepare's validation (ENG-3975): media the stored survey already had does not block a
  // patch that leaves it untouched.
  const mediaInvalidParams = getV3SurveyIntroducedMediaInvalidParams(document.blocks, currentSurvey.blocks);
  if (mediaInvalidParams.length > 0) {
    throw new V3SurveyReferenceValidationError(mediaInvalidParams);
  }

  // An app survey can never be shown without a trigger or a creative that opens it, so reject setting a
  // non-draft status with neither. Triggers only change when the patch carries a `distribution`
  // (top-level replacement); otherwise the survey keeps its current triggers.
  const effectiveTriggers = document.distribution ? document.distribution.triggers : currentSurvey.triggers;
  if (
    await isAppSurveyBlockedFromPublishing({
      surveyId: currentSurvey.id,
      workspaceId: currentSurvey.workspaceId,
      type: currentSurvey.type,
      status: document.status,
      triggers: effectiveTriggers,
    })
  ) {
    throw new V3SurveyReferenceValidationError([
      { name: "triggers", reason: APP_SURVEY_TRIGGER_REQUIRED_MESSAGE },
    ]);
  }

  // ENG-1839: a newly declared field may not take a reserved name. Before the transaction, so a
  // refusal is a validation response rather than a rollback, and before `ensureV3WorkspaceLanguages`
  // — which writes workspace languages — so a rejected patch creates nothing. Names `currentSurvey`
  // already declares are grandfathered and pass untouched.
  //
  // The declared names come from the legacy keys alone: prepare derived them from `embeddedFields`
  // when the request sent it (ENG-6930), and the flat v3 entries are not the `{ field, link }` pairs
  // the guard and the code filler read.
  const declared = { variables: document.variables, hiddenFields: document.hiddenFields };
  const declaredFieldNameErrors = validateNewDeclaredFieldNames({
    existing: collectDeclaredFieldNames(currentSurvey),
    incoming: collectDeclaredFieldNames(declared),
  });
  if (declaredFieldNameErrors.length > 0) {
    throw new V3SurveyReferenceValidationError(
      declaredFieldNameErrors.map((error) => ({
        name: error.field,
        reason: describeDeclaredFieldNameError(error),
        code: "forbidden_identifier" as const,
        identifier: error.field,
      }))
    );
  }

  const languages = await ensureV3WorkspaceLanguages(
    currentSurvey.workspaceId,
    languageRequests,
    requestId,
    transaction?.tx
  );
  const normalizedScheduling = normalizeSurveyScheduling({
    currentStatus: currentSurvey.status,
    closeOn: currentSurvey.closeOn,
    publishOn: currentSurvey.publishOn,
    status: document.status,
  });

  const data: Prisma.SurveyUpdateInput = {
    name: document.name,
    status: document.status,
    metadata: document.metadata,
    showLanguageSwitch: document.showLanguageSwitch,
    autoSelectLanguage: document.autoSelectLanguage,
    welcomeCard: document.welcomeCard,
    // ENG-6782: a block `update` replaces the whole block, so a caller that sends none of the codes
    // would otherwise wipe the stored ones. Carry them over by id first, then code what is new.
    blocks: fillSurveyBlockCodes(
      carryOverCodes(currentSurvey.blocks, stripIsDraftFromBlocks(document.blocks)),
      declared
    ),
    endings: document.endings,
    // ENG-6932: the merged document always carries the rules (omitted keeps the stored ones); none is
    // stored as `null`, which a nullable JSON column takes as `Prisma.DbNull`.
    startLogic: document.startLogic.length > 0 ? document.startLogic : Prisma.DbNull,
    closeOn: normalizedScheduling.closeOn,
    publishOn: normalizedScheduling.publishOn,
    languages: buildSurveyLanguageUpdate(currentSurvey, languages),
    ...(customCss ? { customCss: customCss.stored ?? Prisma.DbNull } : {}),
  };

  // App-only runtime/distribution settings (display scalars, triggers); also yields the targeting write
  // to perform, if any.
  const targetingWrite =
    currentSurvey.type === "app"
      ? await buildV3AppSurveyPatchWrites({
          currentSurvey,
          document,
          data,
          visibleSurveyWhere,
          targetingActor,
          replacesDistribution,
          transaction,
        })
      : null;

  // ENG-6934: the license is resolved here, outside the transaction.
  const syncQuotaMatrix = await prepareV3QuotaMatrixSync(currentSurvey, data.blocks, organizationId);

  const runSurveyUpdate = (client: Prisma.TransactionClient) =>
    client.survey.update({
      // ENG-3069: compare-and-set. `updatedAt` is legal in a unique where (extendedWhereUnique), and
      // Survey's @updatedAt bumps on every writer — so the row matches only if nobody has written
      // since the caller's read. Two agents editing different blocks can no longer silently
      // overwrite each other's whole `blocks` array.
      //
      // `archivedAt: null` makes the pipeline's archived guard hold for the whole request: that guard
      // reads the survey once, up front, and this UPDATE carries `status` from the same read — so an
      // archive landing in between would otherwise be written straight back to `inProgress`.
      where: {
        id: currentSurvey.id,
        archivedAt: null,
        ...(precondition ? { updatedAt: precondition.expectedUpdatedAt } : {}),
        // ENG-7269: a targeting write goes to the segment the survey had at the read. The survey must
        // still be on it, or another save moved it after that write and the PATCH would report targeting
        // it no longer has; the miss rolls the segment write back. The same holds for connecting a saved
        // segment (ENG-7746): two concurrent attaches can't both report success.
        ...(targetingWrite ? { segmentId: targetingWrite.expectedSegmentId } : {}),
      },
      data,
      // Narrow: the survey this returns would describe the Embedded Data rows before the reconcile
      // below, so the transaction re-reads through `selectSurvey` after it instead.
      select: { id: true },
    });

  // One transaction, always. Two writes have to land with the survey or not at all:
  //
  // - Segment filters live on a separate row, so a mid-write failure would leave targeting out of
  //   step with the survey it belongs to.
  // - The EmbeddedData rows are the only place `variables` / `hiddenFields` are stored (ENG-2404),
  //   so a patch that moves them without reconciling the rows would not persist them at all.
  //
  // The reconcile therefore runs here rather than after the commit — matching `updateSurveyInternal`
  // — which is what makes the unconditional transaction necessary: a same-statement fast path can
  // no longer be correct. Under a caller's transaction (ENG-6845) that transaction is this one.
  const writeSurvey = async (tx: Prisma.TransactionClient) => {
    if (targetingWrite?.kind === "filters") {
      await setV3SurveySegmentFilters(
        {
          segmentId: targetingWrite.segmentId,
          filters: targetingWrite.filters,
          ownerSurveyId: currentSurvey.id,
          workspaceId: currentSurvey.workspaceId,
          storedFilters: currentSurvey.segment?.filters ?? [],
        },
        tx
      );
    }
    if (targetingWrite?.kind === "detach") {
      const ownSegmentId = await detachV3SurveyToOwnSegment(tx, {
        surveyId: currentSurvey.id,
        workspaceId: currentSurvey.workspaceId,
        filters: targetingWrite.filters,
      });
      data.segment = { connect: { id: ownSegmentId } };
    }
    if (targetingWrite?.kind === "segment") {
      await lockV3SurveySegmentTarget(tx, {
        workspaceId: currentSurvey.workspaceId,
        segmentId: targetingWrite.segmentId,
        directoryId: targetingWrite.directoryId,
      });
    }

    await runSurveyUpdate(tx);
    // The survey's own private segment goes with the survey that left it, unless something still uses or
    // nests it (ENG-6957, ENG-7269), as when the app loads a segment.
    if (targetingWrite?.kind === "segment" && targetingWrite.leavesOwnSegmentId) {
      await deletePrivateSegmentIfUnused(targetingWrite.leavesOwnSegmentId, currentSurvey.workspaceId, tx);
    }
    // ENG-6934: the quotas' matrix conditions follow a row or column reorder, as the blocks' do.
    await syncQuotaMatrix(tx);

    // ENG-6930: typed Embedded Data, when the request sent it, is the complete set and wins over the
    // legacy keys (which prepare derived from it). Library entries link the workspace's row, read
    // inside this transaction so a field deleted since the request was resolved is refused. Complete
    // by now: prepare filled in every default (`settleV3EmbeddedFieldFormats`). Linked fields a caller
    // hands in (an Update from a Formbricks file, ENG-6851) come first: they are already resolved.
    const typedFields = document.embeddedFields as TV3SurveyEmbeddedField[] | undefined;
    const typedEmbeddedFields =
      !embeddedFields && typedFields
        ? toLinkedEmbeddedFields(
            typedFields,
            await getV3LibraryFieldIdsByKey(tx, currentSurvey.workspaceId, typedFields)
          )
        : undefined;
    if (typedEmbeddedFields && !typedEmbeddedFields.ok) {
      throw new V3SurveyEmbeddedFieldsError(typedEmbeddedFields.invalidParams);
    }
    const linkedEmbeddedFields = embeddedFields ?? typedEmbeddedFields?.fields;

    // ENG-2412: from the patch document — the rows are the only place Embedded Data is stored
    // (ENG-2404). Safe on a partial patch for two reasons: `prepareV3SurveyPatchInput` merges the
    // body over the current survey first, so both keys arrive populated; and
    // `resolveDesiredEmbeddedFields` carries a group's current rows over untouched if its key is
    // absent anyway. `workspaceId` comes from the stored survey, never the client (ENG-1749).
    await reconcileEmbeddedData(tx, {
      surveyId: currentSurvey.id,
      workspaceId: currentSurvey.workspaceId,
      patch: {
        variables: document.variables,
        hiddenFields: document.hiddenFields,
        ...(linkedEmbeddedFields ? { embeddedFields: linkedEmbeddedFields } : {}),
      },
    });

    // Re-read AFTER the reconcile. The response's `variables` / `hiddenFields` — and the audit
    // log's — are derived from the rows at the read seam, so a survey selected before the
    // reconcile would report the pre-patch fields back to the caller that just changed them.
    return tx.survey.findUniqueOrThrow({
      where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
      select: selectSurveyWithCustomCss,
    });
  };

  try {
    const persistedSurvey = transaction
      ? await writeSurvey(transaction.tx)
      : await prisma.$transaction(
          writeSurvey,
          // Matched to the other reconcile call sites: this transaction rewrites blocks and languages,
          // adds an indexed read plus a write per changed field, then reads back through
          // `selectSurvey`'s deep select — enough to approach Prisma's 5s default on a large survey.
          SURVEY_WRITE_TRANSACTION_OPTIONS
        );
    const patchedSurvey = transformPrismaSurvey<TSurvey>(persistedSurvey);

    const finishAfterCommit = async (): Promise<TSurvey> => {
      // ENG-2064: this route writes blocks directly rather than going through updateSurveyInternal, so
      // it needs the same feedback-source reconciliation — it is the surface an automation would use to
      // change a survey's questions. Best-effort; failures log without failing the patch.
      await scheduleFeedbackSourceReconciliation(
        currentSurvey.id,
        currentSurvey.workspaceId,
        persistedSurvey.blocks
      );

      if (customCss) {
        await invalidateCustomCssCaches(currentSurvey.workspaceId);
      }

      return await reconcilePersistedV3SurveyPatch({
        survey: patchedSurvey,
        workspaceId: currentSurvey.workspaceId,
      });
    };

    if (transaction) {
      transaction.afterCommit(finishAfterCommit);
      return patchedSurvey;
    }

    return await finishAfterCommit();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      // Only the survey UPDATE can raise a P2025 here: the segment write wraps its own, the
      // reconcile and trigger writes are `*Many`/`create`, and the re-read runs inside the
      // transaction that just updated the row, so it cannot miss.
      if (error.code === "P2025") {
        throw await resolveUpdateMiss(currentSurvey, precondition, error, targetingWrite?.expectedSegmentId);
      }
      throw new DatabaseError(error.message);
    }

    throw error;
  }
}

/**
 * ENG-6934: the step that makes the quotas' matrix conditions follow a row or column reorder, run
 * inside the patch's transaction. Only where quotas are licensed, as every other quota write is, and
 * only when the blocks hold a matrix (the license is not read otherwise); else a step that does nothing.
 */
async function prepareV3QuotaMatrixSync(
  currentSurvey: TSurvey,
  blocks: Prisma.SurveyUpdateInput["blocks"],
  organizationId: string | undefined
): Promise<(tx: Prisma.TransactionClient) => Promise<void>> {
  const skip = async () => {};
  if (!Array.isArray(blocks) || !hasMatrixElement(blocks)) return skip;
  if (!(await getIsV3QuotasEnabled(currentSurvey.workspaceId, organizationId))) return skip;
  const matrixBlocks: readonly unknown[] = blocks;
  return (tx) => syncQuotaMatrixConditions(tx, currentSurvey.id, matrixBlocks);
}

/** Whether the survey's organization is licensed for quotas; a workspace with none is not. */
async function getIsV3QuotasEnabled(workspaceId: string, organizationId: string | undefined) {
  const resolvedOrganizationId = organizationId ?? (await getOrganizationByWorkspaceId(workspaceId))?.id;
  return resolvedOrganizationId ? getIsQuotasEnabled(resolvedOrganizationId) : false;
}

/**
 * ENG-3641: survey CSS through the shared custom CSS service. The merged document carries the stored
 * source when the patch omits `customCss`, so an unrelated patch is `unchanged` — no plan check, no
 * processing, no write — and only a real addition or edit needs Scale and spends the caller's custom
 * CSS budget. Removal needs neither.
 */
async function resolveV3SurveyPatchCustomCss(
  currentSurvey: TSurvey,
  document: TV3SurveyDocument,
  organizationId: string | undefined,
  principal: string | null | undefined
) {
  const outcome = await resolveCustomCssWrite({
    scope: "survey",
    organizationId:
      organizationId ??
      (async () => {
        const organization = await getOrganizationByWorkspaceId(currentSurvey.workspaceId);
        if (!organization) {
          throw new V3SurveyWritePermissionError(
            `Unable to verify custom CSS permissions for workspaceId: ${currentSurvey.workspaceId}`
          );
        }
        return organization.id;
      }),
    existing: currentSurvey.customCss,
    input: document.customCss ?? null,
    principal,
  });

  if (!outcome.ok) {
    throw toV3CustomCssError(outcome);
  }

  return outcome;
}

function toV3SurveyPreparationError(
  origin: "request" | "storedSurvey" | "embeddedFields" | undefined,
  invalidParams: InvalidParam[]
): Error {
  if (origin === "storedSurvey") return new V3SurveyStoredDocumentError(invalidParams);
  if (origin === "embeddedFields") return new V3SurveyEmbeddedFieldsError(invalidParams);
  return new V3SurveyReferenceValidationError(invalidParams);
}

export interface TPatchV3SurveyOptions {
  requestId?: string;
  organizationId?: string;
  /** The `updatedAt` the write is made against; without one, the body's round-tripped `updatedAt`. */
  precondition?: TV3SurveyWritePrecondition;
  reportedVisibility?: TV3SurveyReportedVisibility;
  /** The surveys the caller may name in targeting (ENG-3282). None when omitted. */
  visibleSurveyWhere?: Prisma.SurveyWhereInput;
  /**
   * Who targets the survey at a saved segment (ENG-7746), whose visibility the segment's filters are
   * checked against (ENG-6870). Omitted, an API key's view, which sees no restricted survey: fails closed.
   */
  targetingActor?: TSurveyActorContext;
  /** Filled with the custom CSS warnings when the patch changed the survey's custom CSS. */
  report?: TV3SurveyWriteReport;
  /** Who processing an added or edited `customCss` is charged to (`getV3CustomCssPrincipal`). */
  customCssPrincipal?: string | null;
  /**
   * A transaction the caller opened, so the patch lands with the caller's own writes or not at all
   * (ENG-6851: an Update from a Formbricks file writes the survey's references in it). See
   * `executeV3SurveyPatch`.
   */
  transaction?: TSurveyWriteTransaction;
  /**
   * The survey's hidden fields and variables with some linked to the workspace's library, in place of
   * the local fields the patch's `variables` and `hiddenFields` would make of them: what an Update
   * from a Formbricks file writes for the shared fields it brings, as its create does. Each linked
   * field is checked against the library before anything is written.
   */
  embeddedFields?: TLinkedEmbeddedField[];
}

export async function patchV3Survey(
  currentSurvey: TSurvey,
  input: unknown,
  {
    requestId,
    organizationId,
    precondition,
    reportedVisibility,
    visibleSurveyWhere = NO_VISIBLE_SURVEYS,
    targetingActor,
    report,
    customCssPrincipal,
    transaction,
    embeddedFields,
  }: TPatchV3SurveyOptions = {}
): Promise<TSurvey> {
  // ENG-6930: library fields linked by key get the library's definition before anything is judged.
  const resolved = await resolveV3EmbeddedFieldLibraryKeys(
    currentSurvey.workspaceId,
    input,
    currentSurvey.embeddedFields
  );
  if (!resolved.ok) {
    throw new V3SurveyEmbeddedFieldsError(resolved.invalidParams);
  }

  const preparation = prepareV3SurveyPatchInput(currentSurvey, resolved.input, { reportedVisibility });
  if (!preparation.ok) {
    throw toV3SurveyPreparationError(preparation.origin, preparation.validation.invalidParams);
  }

  // Two ways in: the block endpoints pass `expectedUpdatedAt` explicitly, while a PATCH caller
  // round-tripping GET output gets it from the body's `updatedAt` via prepare. An explicit one wins.
  const effectivePrecondition = precondition ?? preparation.precondition;

  // Cheap pre-flight so a stale caller gets an accurate 409 without a write attempt. The
  // compare-and-set below remains the actual guarantee — this only improves the error.
  assertV3SurveyPrecondition(currentSurvey, effectivePrecondition);

  await assertV3SurveyWritePermissions(
    {
      workspaceId: currentSurvey.workspaceId,
      blocks: preparation.document.blocks,
      endings: preparation.document.endings,
      welcomeCard: preparation.document.welcomeCard,
      variables: preparation.document.variables,
      previous: {
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        welcomeCard: currentSurvey.welcomeCard,
        variables: currentSurvey.variables,
      },
    },
    organizationId
  );

  await assertV3SurveyTargetingWritePermission(currentSurvey, preparation.document, organizationId);
  const customCss = await resolveV3SurveyPatchCustomCss(
    currentSurvey,
    preparation.document,
    organizationId,
    customCssPrincipal
  );

  const survey = await executeV3SurveyPatch({
    currentSurvey,
    document: preparation.document,
    languageRequests: preparation.languageRequests,
    requestId,
    precondition: effectivePrecondition,
    visibleSurveyWhere,
    targetingActor,
    ...(customCss.changed ? { customCss: { stored: customCss.stored } } : {}),
    replacesDistribution: typeof input === "object" && input !== null && "distribution" in input,
    organizationId,
    embeddedFields,
    transaction,
  });

  if (report && customCss.changed) {
    report.customCssWarnings = customCss.warnings;
  }

  return survey;
}
