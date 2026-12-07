import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { DatabaseError } from "@formbricks/types/errors";
import { carryOverCodes } from "@formbricks/types/surveys/fill-missing-codes";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TV3SurveyWriteReport } from "@/app/api/v3/lib/custom-css";
import type { TAuthorizationActor } from "@/lib/authorization";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { fillSurveyBlockCodes } from "@/lib/survey/fill-codes";
import { selectSurveyWithCustomCss } from "@/lib/survey/service";
import { stripIsDraftFromBlocks, transformPrismaSurvey } from "@/lib/survey/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import {
  SURVEY_WRITE_TRANSACTION_OPTIONS,
  type TSurveyWriteTransaction,
} from "@/lib/survey/write-transaction";
import { lockBrandKitForUse } from "@/modules/brand-kits/lib/kit-use";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { invalidateCustomCssCaches } from "@/modules/custom-css/lib/service";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import { normalizeSurveyScheduling } from "@/modules/survey/scheduling/lib/survey-scheduling";
import { V3SurveyEmbeddedFieldsError } from "./embedded-fields";
import { resolveV3EmbeddedFieldLibraryKeys } from "./embedded-fields-library";
import { type TV3SurveyLanguageRequest, ensureV3WorkspaceLanguages } from "./languages";
import { assertV3SurveyPatchDocumentAllowed } from "./patch-document-checks";
import { buildV3AppSurveyPatchWrites } from "./patch-targeting-writes";
import {
  type TV3SurveyWritePrecondition,
  assertV3SurveyPrecondition,
  resolveUpdateMiss,
  toV3SurveyPreparationError,
} from "./patch-write-outcomes";
import {
  buildSurveyLanguageUpdate,
  prepareV3QuotaMatrixSync,
  reconcilePersistedV3SurveyPatch,
  reconcileV3SurveyPatchEmbeddedData,
  resolveV3SurveyPatchCustomCss,
} from "./patch-write-steps";
import { type TV3SurveyReportedVisibility, prepareV3SurveyPatchInput } from "./prepare";
import {
  detachV3SurveyToOwnSegment,
  lockV3SurveyOwnSegmentAttributeKeys,
  lockV3SurveySegmentTarget,
} from "./saved-segment-targeting";
import type { TV3SurveyDocument } from "./schemas";
import { setV3SurveySegmentFilters } from "./targeting";
import { NO_VISIBLE_SURVEYS } from "./visibility-context";
import { assertV3SurveyTargetingWritePermission, assertV3SurveyWritePermissions } from "./write-permissions";

/** The visibility a saved segment is checked against when no caller is given: an API key's, which fails closed. */
const NO_TARGETING_ACTOR: TSurveyActorContext = { enforced: true, kind: "apiKey" };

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
  /** See {@link TPatchV3SurveyOptions.targetingActor}. */
  targetingActor?: TSurveyActorContext;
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
    targetingActor = NO_TARGETING_ACTOR,
    customCss,
    brandKitId,
    keptBrandKitId,
    replacesDistribution = false,
    organizationId,
    embeddedFields,
    transaction,
  } = params;
  await assertV3SurveyPatchDocumentAllowed(currentSurvey, document);
  // From the legacy keys alone, as the checks read them: prepare derived them from `embeddedFields`.
  const declared = { variables: document.variables, hiddenFields: document.hiddenFields };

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
    ...connectBrandKit(brandKitId),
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

  // A targeting write without a precondition still writes the whole merged document, read without a lock:
  // it lands only on the survey as read, so a concurrent rename isn't reverted (409 instead).
  const expectedUpdatedAt =
    precondition?.expectedUpdatedAt ?? (targetingWrite ? currentSurvey.updatedAt : undefined);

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
        ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
        // ENG-7269: a targeting write goes to the segment the survey had at the read. The survey must
        // still be on it, or another save moved it after that write and the PATCH would report targeting
        // it no longer has; the miss rolls the segment write back. The same holds for connecting a saved
        // segment (ENG-7746): two concurrent attaches can't both report success.
        ...(targetingWrite ? { segmentId: targetingWrite.expectedSegmentId } : {}),
        ...(keptBrandKitId ? { brandKitId: keptBrandKitId } : {}),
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
    // ADR-0068: the new kit must still be available in the workspace when the write lands; this also
    // serializes with a save that narrows the kit (`lockBrandKitForUse`).
    if (brandKitId) {
      await lockBrandKitForUse(tx, { brandKitId, workspaceId: currentSurvey.workspaceId });
    }
    if (targetingWrite?.kind === "filters") {
      await lockV3SurveyOwnSegmentAttributeKeys(tx, {
        workspaceId: currentSurvey.workspaceId,
        directoryId: targetingWrite.directoryId,
        filters: targetingWrite.filters,
        storedFilters: currentSurvey.segment?.filters ?? [],
      });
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
        directoryId: targetingWrite.directoryId,
        filters: targetingWrite.filters,
      });
      data.segment = { connect: { id: ownSegmentId } };
    }
    if (targetingWrite?.kind === "segment") {
      await lockV3SurveySegmentTarget(tx, {
        workspaceId: currentSurvey.workspaceId,
        segmentId: targetingWrite.segmentId,
        directoryId: targetingWrite.directoryId,
        actor: targetingActor,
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

    await reconcileV3SurveyPatchEmbeddedData(tx, { currentSurvey, document, embeddedFields });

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
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      // Only the survey UPDATE can raise a P2025 here: the segment write wraps its own, the
      // reconcile and trigger writes are `*Many`/`create`, and the re-read runs inside the
      // transaction that just updated the row, so it cannot miss.
      if (error.code === "P2025") {
        throw await resolveUpdateMiss(
          currentSurvey,
          precondition,
          error,
          targetingWrite?.expectedSegmentId,
          keptBrandKitId
        );
      }
      throw new DatabaseError(error.message);
    }

    throw error;
  }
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
    targetingActor,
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
    targetingActor,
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
