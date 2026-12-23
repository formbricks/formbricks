import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { toV3CustomCssError } from "@/app/api/v3/lib/custom-css";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { selectSurveyWithCustomCss } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { resolveCustomCssWrite } from "@/modules/custom-css/lib/service";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { hasMatrixElement, syncQuotaMatrixConditions } from "@/modules/ee/quotas/lib/quotas";
import {
  isSurveySchedulingDue,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import {
  type TV3SurveyEmbeddedField,
  V3SurveyEmbeddedFieldsError,
  toLinkedEmbeddedFields,
} from "./embedded-fields";
import { getV3LibraryFieldIdsByKey } from "./embedded-fields-library";
import type { TV3SurveyDocument } from "./schemas";
import { V3SurveyWritePermissionError } from "./write-permissions";

/**
 * The steps of a v3 survey patch's write besides targeting: the languages and custom CSS it writes, the
 * quota sync and Embedded Data rows that land in its transaction, and the schedule reconciled after it.
 */

/** The survey's languages as a nested update: flags on the kept ones, the added ones created, the dropped ones deleted. */
export function buildSurveyLanguageUpdate(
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

/**
 * ENG-6934: the step that makes the quotas' matrix conditions follow a row or column reorder, run
 * inside the patch's transaction. Only where quotas are licensed, as every other quota write is, and
 * only when the blocks hold a matrix (the license is not read otherwise); else a step that does nothing.
 */
export async function prepareV3QuotaMatrixSync(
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
 * processing, no write — and only a real addition or edit needs plan access and spends the caller's custom
 * CSS budget. Removal needs neither.
 */
export async function resolveV3SurveyPatchCustomCss(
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

/** The survey's Embedded Data rows after a patch, written in its transaction. */
export async function reconcileV3SurveyPatchEmbeddedData(
  tx: Prisma.TransactionClient,
  {
    currentSurvey,
    document,
    embeddedFields,
  }: {
    currentSurvey: TSurvey;
    document: TV3SurveyDocument;
    embeddedFields: TLinkedEmbeddedField[] | undefined;
  }
): Promise<void> {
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
}

/** After the commit: a survey whose schedule fell due is reconciled now, and re-read when that changed it. */
export async function reconcilePersistedV3SurveyPatch({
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
