import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { THubFieldType } from "@formbricks/types/feedback-source";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { assertNewlyAttachedSurveysWorkspaceVisible } from "@/lib/survey/visibility/outbound";
import type { TFormbricksMappingsInput } from "./service";
import { indexSurveyElements } from "./survey-elements";

type TResolvedSurveyMappings = {
  surveyId: string;
  mappings: { surveyId: string; elementId: string; hubFieldType: THubFieldType }[];
  /**
   * Whether the selection covered every element of this survey that could be mapped. This is the one
   * moment the full candidate set is known, so it is where the survey's `elementScope` is decided —
   * afterwards a survey that has gained a question is indistinguishable from one whose questions were
   * deliberately excluded.
   */
  coversEverySupportedElement: boolean;
};

const resolveSurveyMappings = (
  surveyId: string,
  elementIds: string[],
  blocks: TSurveyBlock[]
): TResolvedSurveyMappings => {
  const { supportedHubFieldTypes, pickedOnly } = indexSurveyElements(blocks);

  const mappings = elementIds.flatMap((elementId) => {
    const hubFieldType = supportedHubFieldTypes.get(elementId);
    if (!hubFieldType) {
      // Either the element does not exist on this survey, or its type has no Hub field. Both are
      // caller mistakes rather than failures, so they are skipped with a warning as before.
      logger.warn(
        { surveyId, elementId },
        "Skipping unknown or unmappable elementId when building feedbackSource mappings"
      );
      return [];
    }

    return [{ surveyId, elementId, hubFieldType }];
  });

  const selected = new Set(mappings.map((m) => m.elementId));
  const autoMapped = [...supportedHubFieldTypes.keys()].filter((elementId) => !pickedOnly.has(elementId));
  // A survey with nothing but form fields to map covers nothing automatically: picking some of them must
  // not start sending every question added later.
  const coversEverySupportedElement =
    (autoMapped.length > 0 || pickedOnly.size === 0) &&
    autoMapped.every((elementId) => selected.has(elementId));

  return { surveyId, mappings, coversEverySupportedElement };
};

/**
 * Builds the Formbricks-survey mapping input for a feedback source, and is the single place that
 * binds the mapped surveys to the workspace the caller was authorized on. Every survey must live in
 * `workspaceId`; unknown elements and element types with no Hub field are skipped with a warning.
 *
 * Also decides the survey's `elementScope`, which later tells reconciliation whether a question added
 * to this survey should be mapped automatically. It is derived here rather than accepted from
 * the caller so it can never disagree with the mapping rows it describes.
 */
export const resolveFormbricksMappingsInput = async (
  entries: { surveyId: string; elementIds: string[] }[],
  workspaceId: string,
  /** Surveys the source already maps; only newly mapped ones must be workspace-visible (ENG-3283). */
  previousSurveyIds: ReadonlyArray<string> = []
): Promise<TFormbricksMappingsInput> => {
  // An input can split a survey's selection across multiple entries. Resolve the union once.
  const selections = Map.groupBy(entries, ({ surveyId }) => surveyId);
  const surveys: { id: string; blocks: TSurveyBlock[] }[] = await prisma.survey.findMany({
    where: { workspaceId, id: { in: [...selections.keys()] } },
    select: { id: true, blocks: true },
    take: selections.size,
  });
  const blocksBySurvey = new Map(surveys.map(({ id, blocks }) => [id, blocks]));
  const resolved = Array.from(selections, ([surveyId, parts]) => {
    const blocks = blocksBySurvey.get(surveyId);
    if (!blocks) throw new ResourceNotFoundError("Survey", surveyId);
    return resolveSurveyMappings(
      surveyId,
      parts.flatMap(({ elementIds }) => elementIds),
      blocks
    );
  });
  // Check visibility only after pinning every survey to the workspace to avoid disclosing foreign ids.
  await assertNewlyAttachedSurveysWorkspaceVisible([...selections.keys()], previousSurveyIds);
  const mappings = resolved.flatMap((selection) => selection.mappings);
  if (mappings.length === 0 || resolved.some((selection) => selection.mappings.length === 0)) {
    throw new InvalidInputError("No supported survey questions selected for feedbackSource mapping");
  }

  const surveyScopes: TFormbricksMappingsInput["surveyScopes"] = resolved.map(
    ({ surveyId, coversEverySupportedElement }) => ({
      surveyId,
      elementScope: coversEverySupportedElement ? "all" : "specific",
    })
  );
  const elementScope = surveyScopes.every((scope) => scope.elementScope === "all") ? "all" : "specific";
  return { type: "formbricks_survey", mappings, surveyScopes, elementScope };
};

/** Recheck new attachments under lock. An existing connection may be edited after restriction. */
export const assertSurveyAttachmentsAllowed = async (
  tx: Prisma.TransactionClient,
  feedbackSourceId: string,
  workspaceId: string,
  surveyIds: string[]
) => {
  const added = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM "Survey" s
    WHERE s."workspaceId" = ${workspaceId} AND s.id = ANY(${surveyIds}::text[])
      AND NOT EXISTS (
        SELECT FROM "FeedbackSourceFormbricksMapping" m
        WHERE m."workspaceId" = s."workspaceId" AND m.feedback_source_id = ${feedbackSourceId}
          AND m."surveyId" = s.id
      )
    ORDER BY s.id FOR SHARE OF s`;
  await assertNewlyAttachedSurveysWorkspaceVisible(
    added.map(({ id }) => id),
    [],
    tx
  );
};
