import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { PrismaClientKnownRequestError } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { hasUnfinishedShowConditions } from "@formbricks/types/show-conditions";
import {
  collectDeclaredFieldNames,
  describeDeclaredFieldNameError,
  validateNewDeclaredFieldNames,
} from "@formbricks/types/surveys/declared-field-guard";
import { applyEarlierLabels } from "@formbricks/types/surveys/earlier-labels";
import { carryOverCodes } from "@formbricks/types/surveys/fill-missing-codes";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TV3SurveyWriteReport, toV3CustomCssError } from "@/app/api/v3/lib/custom-css";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { getActionClasses, getActionClassesInTransaction } from "@/lib/actionClass/service";
import type { TAuthorizationActor } from "@/lib/authorization";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { hasResponsesLockingDateFormats, patchSendsBlocks } from "@/lib/survey/date-format-lock";
import { fillSurveyBlockCodes } from "@/lib/survey/fill-codes";
import { APP_SURVEY_TRIGGER_REQUIRED_MESSAGE } from "@/lib/survey/publish-rule";
import { isOwnPrivateSegment } from "@/lib/survey/segment-ownership";
import { selectSurveyWithCustomCss } from "@/lib/survey/service";
import { stripIsDraftFromBlocks, transformPrismaSurvey } from "@/lib/survey/utils";
import {
  SURVEY_WRITE_TRANSACTION_OPTIONS,
  type TSurveyWriteTransaction,
} from "@/lib/survey/write-transaction";
import { isPrismaKnownRequestError } from "@/lib/utils/prisma-error";
import { lockBrandKitForUse } from "@/modules/brand-kits/lib/kit-use";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { invalidateCustomCssCaches, resolveCustomCssWrite } from "@/modules/custom-css/lib/service";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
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
import type { TV3SurveyDocument } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3OwnSegmentNotNestedElsewhere,
  assertV3SurveyTargetingFilterReferences,
  setV3SurveySegmentFilters,
  sharedSegmentTargetingError,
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

type TV3SegmentFilterWrite = {
  segmentId: string;
  filters: NonNullable<TV3SurveyDocument["targeting"]>["filters"];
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
 * and return the segment-filter write to perform, if targeting actually changed. Trigger ids are
 * validated first so an invalid id fails before any write. The segment write is RETURNED rather than
 * executed so the caller can run it in the same transaction as the survey update. Entitlement for
 * changed targeting is gated upstream in `patchV3Survey`.
 */
async function buildV3AppSurveyPatchWrites(params: {
  currentSurvey: TSurvey;
  document: TV3SurveyDocument;
  data: Prisma.SurveyUpdateInput;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
  replacesDistribution: boolean;
  transaction: TSurveyWriteTransaction | undefined;
}): Promise<TV3SegmentFilterWrite | null> {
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

  const nextFilters = document.targeting?.filters ?? [];
  const segmentId = currentSurvey.segment?.id;
  const filtersChanged = !areV3SurveyTargetingFiltersEqual(currentSurvey.segment?.filters ?? [], nextFilters);

  if (!filtersChanged) {
    return null;
  }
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
  // of those surveys and audit the segment change — never as a side effect of a survey PATCH.
  if (!isOwnPrivateSegment(currentSurvey, segmentId)) {
    throw sharedSegmentTargetingError();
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

  return { segmentId, filters: nextFilters };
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

/**
 * ENG-7670: the patch sent back the kit the survey had when it was read, but another save moved the survey
 * to another kit before this write. The request was fine, so the v3 layer answers 409 and the caller
 * re-reads and retries: answering 200 would report the kit it asked for as kept while the other one stays.
 */
export class V3SurveyBrandKitChangedError extends Error {
  constructor() {
    super("The survey's brand kit changed since it was read. Re-read the survey and retry.");
    this.name = "V3SurveyBrandKitChangedError";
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
 * The revision a write may land on. ADR 0069: a published survey's earlier texts are derived from the
 * survey read, so even a caller without a precondition writes only onto that revision. Two unconditional
 * patches racing on the same read would otherwise each keep only the text both replaced, and answers
 * given with the first one's text would stop matching their option. The loser gets the stale-survey
 * 409, to re-read and retry.
 */
const writePreconditionOf = (
  currentSurvey: Pick<TSurvey, "status" | "updatedAt">,
  nextStatus: TSurvey["status"],
  precondition: TV3SurveyWritePrecondition | undefined
): TV3SurveyWritePrecondition | undefined =>
  precondition ??
  // A publish too: it derives no earlier texts from the draft it read, so a competing publish that
  // landed first, and may already hold answers, must not lose its texts to this one.
  (currentSurvey.status === "draft" && nextStatus === "draft"
    ? undefined
    : { expectedUpdatedAt: currentSurvey.updatedAt });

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
  expectedSegmentId?: string,
  expectedBrandKitId?: string
): Promise<Error> {
  const row = await prisma.survey.findFirst({
    where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
    select: { updatedAt: true, archivedAt: true, segmentId: true, brandKitId: true },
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
  if (expectedSegmentId && row.segmentId !== expectedSegmentId) {
    return new V3SurveyTargetingChangedError();
  }
  if (expectedBrandKitId && row.brandKitId !== expectedBrandKitId) {
    return new V3SurveyBrandKitChangedError();
  }

  // Live, unarchived, unconditional — and the UPDATE still missed it. Not a state this code can explain.
  return new DatabaseError(cause.message);
}

/** The survey UPDATE matched no row, told apart from any other write's P2025 in the same transaction. */
class SurveyRowMissed extends Error {
  constructor(override readonly cause: PrismaClientKnownRequestError) {
    super(cause.message);
    this.name = "SurveyRowMissed";
  }
}

/** ENG-7670: the survey's new kit as a relation write; nothing when the patch keeps its kit. */
const connectBrandKit = (brandKitId: string | undefined): Pick<Prisma.SurveyUpdateInput, "brandKit"> =>
  brandKitId ? { brandKit: { connect: { id: brandKitId } } } : {};

/** Whether a patch changed what the workspace's cached environment state carries: CSS or the survey's kit. */
const changesWorkspaceState = (customCss: unknown, brandKitId: string | undefined): boolean =>
  customCss !== undefined || brandKitId !== undefined;

export async function executeV3SurveyPatch(params: {
  currentSurvey: TSurvey;
  document: TV3SurveyDocument;
  languageRequests: TV3SurveyLanguageRequest[];
  requestId?: string;
  precondition?: TV3SurveyWritePrecondition;
  /** The surveys the caller may reference in targeting (ENG-3282). Omitted, nothing is referenceable. */
  visibleSurveyWhere?: Prisma.SurveyWhereInput;
  /**
   * ENG-3641: the custom CSS to store, already resolved by the shared custom CSS service. Present only
   * when the CSS actually changed; absent leaves the column untouched.
   */
  customCss?: { stored: TCustomCssStored | null };
  /** ENG-7670: the brand kit to move the survey to, already checked usable in its workspace. */
  brandKitId?: string;
  /**
   * ENG-7670: the kit the patch sent back unchanged. The write lands only while the survey still has it,
   * so a save that moved the survey meanwhile answers 409 instead of keeping the other kit.
   */
  keptBrandKitId?: string;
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
    customCss,
    brandKitId,
    keptBrandKitId,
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
    // ADR 0069: earlier texts are the server's alone, carried over by option id and added on a rename.
    blocks: fillSurveyBlockCodes(
      applyEarlierLabels(
        currentSurvey,
        carryOverCodes(currentSurvey.blocks, stripIsDraftFromBlocks(document.blocks))
      ),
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
    ...connectBrandKit(brandKitId),
  };

  // App-only runtime/distribution settings (display scalars, triggers); also yields the segment
  // targeting write to perform, if any.
  const segmentFilterWrite =
    currentSurvey.type === "app"
      ? await buildV3AppSurveyPatchWrites({
          currentSurvey,
          document,
          data,
          visibleSurveyWhere,
          replacesDistribution,
          transaction,
        })
      : null;

  // ENG-6934: the license is resolved here, outside the transaction.
  const syncQuotaMatrix = await prepareV3QuotaMatrixSync(currentSurvey, data.blocks, organizationId);

  const writePrecondition = writePreconditionOf(currentSurvey, document.status, precondition);

  const runSurveyUpdate = (client: Prisma.TransactionClient) =>
    client.survey
      .update({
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
          ...(writePrecondition ? { updatedAt: writePrecondition.expectedUpdatedAt } : {}),
          // ENG-7269: a targeting write goes to the segment the survey had at the read. The survey must
          // still be on it, or another save moved it after that write and the PATCH would report targeting
          // it no longer has; the miss rolls the segment write back.
          ...(segmentFilterWrite ? { segmentId: segmentFilterWrite.segmentId } : {}),
          ...(keptBrandKitId ? { brandKitId: keptBrandKitId } : {}),
        },
        data,
        // Narrow: the survey this returns would describe the Embedded Data rows before the reconcile
        // below, so the transaction re-reads through `selectSurvey` after it instead.
        select: { id: true },
      })
      .catch((error: unknown) => {
        throw isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)
          ? new SurveyRowMissed(error)
          : error;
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
    // ADR-0068: the new kit must still be available in the workspace when the write lands; this also
    // serializes with a save that narrows the kit (`lockBrandKitForUse`).
    if (brandKitId) {
      await lockBrandKitForUse(tx, { brandKitId, workspaceId: currentSurvey.workspaceId });
    }
    if (segmentFilterWrite) {
      await setV3SurveySegmentFilters(
        {
          ...segmentFilterWrite,
          ownerSurveyId: currentSurvey.id,
          workspaceId: currentSurvey.workspaceId,
          storedFilters: currentSurvey.segment?.filters ?? [],
        },
        tx
      );
    }

    await runSurveyUpdate(tx);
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

      // The environment state carries each survey's CSS and its kit's look, so either change drops it.
      if (changesWorkspaceState(customCss, brandKitId)) {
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
    // Only the survey UPDATE's own miss says the survey moved on. Another write's P2025 — a quota the
    // re-sync updates, deleted under it — is a database error like any other.
    if (error instanceof SurveyRowMissed) {
      throw await resolveUpdateMiss(
        currentSurvey,
        writePrecondition,
        error.cause,
        segmentFilterWrite?.segmentId,
        keptBrandKitId
      );
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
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

/**
 * ENG-7670: the kit a patch moves the survey to, or `undefined` when it keeps its kit (none sent, or the
 * stored one sent back). The new kit must be usable in the survey's workspace (write access there, and the
 * kit available in it); otherwise `BrandKitNotUsableError`, which answers 404 or 403 like the kit itself.
 */
async function resolveV3SurveyBrandKitChange(
  currentSurvey: TSurvey,
  requested: string | undefined,
  actor: TAuthorizationActor | undefined
): Promise<string | undefined> {
  if (requested === undefined || requested === currentSurvey.brandKitId) return undefined;
  await assertBrandKitUsable({ actor, brandKitId: requested, workspaceId: currentSurvey.workspaceId });
  return requested;
}

export interface TPatchV3SurveyOptions {
  requestId?: string;
  organizationId?: string;
  /** The `updatedAt` the write is made against; without one, the body's round-tripped `updatedAt`. */
  precondition?: TV3SurveyWritePrecondition;
  reportedVisibility?: TV3SurveyReportedVisibility;
  /** The surveys the caller may name in targeting (ENG-3282). None when omitted. */
  visibleSurveyWhere?: Prisma.SurveyWhereInput;
  /** Filled with the custom CSS warnings when the patch changed the survey's custom CSS. */
  report?: TV3SurveyWriteReport;
  /** Who processing an added or edited `customCss` is charged to (`getV3CustomCssPrincipal`). */
  customCssPrincipal?: string | null;
  /**
   * ENG-7670: who is patching, for the brand kit check (ADR-0068). Without one, a patch that changes
   * `brandKitId` is refused; one that leaves it as stored needs none.
   */
  actor?: TAuthorizationActor;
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
    report,
    customCssPrincipal,
    actor,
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

  const preparation = prepareV3SurveyPatchInput(currentSurvey, resolved.input, {
    reportedVisibility,
    // A patch without blocks cannot change a date question's order, so it skips the read.
    hasResponses:
      patchSendsBlocks(resolved.input) &&
      (await hasResponsesLockingDateFormats(currentSurvey, transaction?.tx)),
  });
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
  const brandKitId = await resolveV3SurveyBrandKitChange(currentSurvey, preparation.brandKitId, actor);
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
    ...(customCss.changed ? { customCss: { stored: customCss.stored } } : {}),
    ...(brandKitId ? { brandKitId } : {}),
    ...(preparation.brandKitId !== undefined && preparation.brandKitId === currentSurvey.brandKitId
      ? { keptBrandKitId: preparation.brandKitId }
      : {}),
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
