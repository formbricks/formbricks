import "server-only";
import { Prisma } from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TV3SurveyWriteReport } from "@/app/api/v3/lib/custom-css";
import type { TAuthorizationActor } from "@/lib/authorization";
import { hasResponsesLockingDateFormats, patchSendsBlocks } from "@/lib/survey/date-format-lock";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { type TSurveyWriteTransaction } from "@/lib/survey/write-transaction";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { V3SurveyEmbeddedFieldsError } from "./embedded-fields";
import { resolveV3EmbeddedFieldLibraryKeys } from "./embedded-fields-library";
import { executeV3SurveyPatch } from "./patch";
import {
  type TV3SurveyWritePrecondition,
  assertV3SurveyPrecondition,
  toV3SurveyPreparationError,
} from "./patch-write-outcomes";
import { resolveV3SurveyPatchCustomCss } from "./patch-write-steps";
import { type TV3SurveyReportedVisibility, prepareV3SurveyPatchInput } from "./prepare";
import { NO_VISIBLE_SURVEYS } from "./visibility-context";
import { assertV3SurveyTargetingWritePermission, assertV3SurveyWritePermissions } from "./write-permissions";

/**
 * The entry a survey PATCH takes: the checks and preparation that run before anything is written, and the
 * write itself (`executeV3SurveyPatch` in `patch.ts`, which callers with their own checks also use).
 */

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
