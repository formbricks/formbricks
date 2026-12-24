import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import {
  getUniqueConstraintFields,
  isForeignKeyConstraintError,
  isPrismaKnownRequestError,
  isUniqueConstraintError,
  prismaErrorMetaIncludes,
} from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import type { PrismaClientKnownRequestError } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { ZId, ZOptionalNumber } from "@formbricks/types/common";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TFeedbackSource,
  TFeedbackSourceCreateInput,
  TFeedbackSourceElementScope,
  TFeedbackSourceFieldMappingCreateInput,
  TFeedbackSourceFormbricksMappingCreateInput,
  TFeedbackSourceUpdateInput,
  TFeedbackSourceWithMappings,
  ZFeedbackSourceCreateInput,
  ZFeedbackSourceUpdateInput,
} from "@formbricks/types/feedback-source";
import { ITEMS_PER_PAGE } from "../constants";
import { validateInputs } from "../utils/validate";
import { assertSurveyAttachmentsAllowed } from "./mappings";

const selectFeedbackSourceWithMappings = {
  id: true,
  createdAt: true,
  updatedAt: true,
  name: true,
  type: true,
  status: true,
  importMode: true,
  elementScope: true,
  workspaceId: true,
  feedbackDirectoryId: true,
  lastSyncAt: true,
  createdBy: true,
  creator: { select: { name: true } },
  formbricksMappings: {
    select: {
      id: true,
      createdAt: true,
      feedbackSourceId: true,
      workspaceId: true,
      surveyId: true,
      elementId: true,
      hubFieldType: true,
      customFieldLabel: true,
    },
  },
  fieldMappings: {
    select: {
      id: true,
      createdAt: true,
      feedbackSourceId: true,
      workspaceId: true,
      sourceFieldId: true,
      targetFieldId: true,
      staticValue: true,
    },
  },
} satisfies Prisma.FeedbackSourceSelect;

const selectFeedbackSource = {
  id: true,
  createdAt: true,
  updatedAt: true,
  name: true,
  type: true,
  status: true,
  importMode: true,
  elementScope: true,
  workspaceId: true,
  feedbackDirectoryId: true,
  lastSyncAt: true,
  createdBy: true,
} satisfies Prisma.FeedbackSourceSelect;

type PrismaFeedbackSourceWithCreator = Prisma.FeedbackSourceGetPayload<{
  select: typeof selectFeedbackSourceWithMappings;
}>;

const mapFeedbackSourceWithMappings = (
  feedbackSource: PrismaFeedbackSourceWithCreator
): TFeedbackSourceWithMappings => {
  const { creator, ...rest } = feedbackSource;
  return { ...rest, creatorName: creator?.name ?? null } as TFeedbackSourceWithMappings;
};

export const getFeedbackSourcesWithMappings = reactCache(
  async (workspaceId: string, page?: number): Promise<TFeedbackSourceWithMappings[]> => {
    validateInputs([workspaceId, ZId], [page, ZOptionalNumber]);

    try {
      const feedbackSources = await prisma.feedbackSource.findMany({
        where: {
          workspaceId,
        },
        select: selectFeedbackSourceWithMappings,
        orderBy: {
          createdAt: "desc",
        },
        take: page ? ITEMS_PER_PAGE : undefined,
        skip: page ? ITEMS_PER_PAGE * (page - 1) : undefined,
      });

      return feedbackSources.map(mapFeedbackSourceWithMappings);
    } catch (error) {
      if (isPrismaKnownRequestError(error)) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/**
 * The columns a request about one source is authorized and resolved against: the workspace it lives in,
 * its feedback directory, its type and the surveys it maps. Null for an id no source has.
 */
export const getFeedbackSourceScope = reactCache(async (feedbackSourceId: string) => {
  validateInputs([feedbackSourceId, ZId]);
  return prisma.feedbackSource.findUnique({
    where: { id: feedbackSourceId },
    select: {
      workspaceId: true,
      feedbackDirectoryId: true,
      type: true,
      formbricksMappings: { select: { surveyId: true } },
    },
  });
});

export const getFeedbackSourceWithMappingsById = reactCache(
  async (feedbackSourceId: string, workspaceId: string): Promise<TFeedbackSourceWithMappings | null> => {
    validateInputs([feedbackSourceId, ZId], [workspaceId, ZId]);

    try {
      const feedbackSource = await prisma.feedbackSource.findUnique({
        where: {
          id: feedbackSourceId,
          workspaceId,
        },
        select: selectFeedbackSourceWithMappings,
      });

      return feedbackSource ? mapFeedbackSourceWithMappings(feedbackSource) : null;
    } catch (error) {
      if (isPrismaKnownRequestError(error)) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

export const getFeedbackSourcesBySurveyId = reactCache(
  async (surveyId: string): Promise<TFeedbackSourceWithMappings[]> => {
    validateInputs([surveyId, ZId]);

    try {
      const feedbackSources = await prisma.feedbackSource.findMany({
        where: {
          type: "formbricks_survey",
          status: "active",
          formbricksMappings: {
            some: {
              surveyId,
            },
          },
        },
        select: selectFeedbackSourceWithMappings,
      });

      return feedbackSources.map(mapFeedbackSourceWithMappings);
    } catch (error) {
      if (isPrismaKnownRequestError(error)) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/**
 * Every source tracking `surveyId`, including surveys with a scope but no eligible questions.
 *
 * Deliberately not filtered to `active` like the publish-path reader above, and deliberately not
 * request-cached: a paused source is exactly the one whose rows must not be allowed to drift. A
 * question retyped to contactInfo while a source is paused would otherwise keep its stale mapping,
 * and resuming the source does not reconcile (it submits no mappings), so the first response after a
 * resume would publish that answer. Keeping paused rows correct costs nothing and is what makes
 * resuming safe.
 */
export const getFeedbackSourcesToReconcile = async (surveyId: string) => {
  validateInputs([surveyId, ZId]);

  try {
    const feedbackSources = await prisma.feedbackSource.findMany({
      where: {
        type: "formbricks_survey",
        surveyScopes: { some: { surveyId } },
      },
      select: {
        id: true,
        workspaceId: true,
        surveyScopes: { where: { surveyId }, select: { elementScope: true } },
        formbricksMappings: {
          where: { surveyId },
          select: { surveyId: true, elementId: true, hubFieldType: true },
        },
      },
    });

    return feedbackSources.map(({ surveyScopes, ...source }) => ({
      ...source,
      // At most one scope by the composite key. Never widen a missing selection.
      elementScope: surveyScopes[0]?.elementScope ?? "specific",
    }));
  } catch (error) {
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};

export const updateFeedbackSource = async (
  feedbackSourceId: string,
  workspaceId: string,
  data: TFeedbackSourceUpdateInput
): Promise<TFeedbackSource> => {
  validateInputs([feedbackSourceId, ZId], [data, ZFeedbackSourceUpdateInput], [workspaceId, ZId]);

  try {
    const feedbackSource = await prisma.feedbackSource.update({
      where: {
        id: feedbackSourceId,
        workspaceId,
      },
      data: {
        name: data.name,
        status: data.status,
        importMode: data.importMode,
        lastSyncAt: data.lastSyncAt,
      },
      select: selectFeedbackSource,
    });

    return feedbackSource;
  } catch (error) {
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("FeedbackSource", feedbackSourceId);
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};

export const deleteFeedbackSource = async (
  feedbackSourceId: string,
  workspaceId: string
): Promise<TFeedbackSource> => {
  validateInputs([feedbackSourceId, ZId], [workspaceId, ZId]);

  try {
    const feedbackSource = await prisma.feedbackSource.delete({
      where: {
        id: feedbackSourceId,
        workspaceId,
      },
      select: selectFeedbackSource,
    });

    return feedbackSource;
  } catch (error) {
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("FeedbackSource", feedbackSourceId);
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};

// -- Composite functions --

const mapUniqueConstraintError = (error: PrismaClientKnownRequestError): InvalidInputError => {
  const fields = getUniqueConstraintFields(error);
  // The driver adapter reports the underlying DB column names, so match the Prisma field name AND
  // its @map()-ed column name for mapped fields (sourceFieldId/targetFieldId). Unmapped fields
  // (elementId/surveyId) match by their identical column name.
  const has = (...names: string[]): boolean => names.some((name) => fields.includes(name));
  if (has("elementId", "surveyId")) {
    return new InvalidInputError("FEEDBACK_SOURCE_FORMBRICKS_MAPPING_DUPLICATE");
  }
  if (has("sourceFieldId", "source_field_id", "targetFieldId", "target_field_id")) {
    return new InvalidInputError("FEEDBACK_SOURCE_FIELD_MAPPING_DUPLICATE");
  }
  return new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE");
};

/**
 * Detects a foreign-key violation of the composite FeedbackSource -> FeedbackDirectoryWorkspace
 * constraint (ENG-1148). The Prisma P2003 `meta` shape varies by version/adapter, so the match is on
 * the constraint name anywhere in `meta`; the fallback (for shapes that only expose columns) is
 * anchored to the `FeedbackSource` table so an unrelated future junction table carrying both column
 * names can't be misclassified. Other FK violations fall through to the caller's generic handling.
 */
export const isDirectoryWorkspaceFkViolation = (error: PrismaClientKnownRequestError): boolean =>
  isForeignKeyConstraintError(error) &&
  (prismaErrorMetaIncludes(error, "FeedbackSource_feedbackDirectoryId_workspaceId_fkey") ||
    prismaErrorMetaIncludes(error, "FeedbackSource", "feedbackDirectoryId", "workspaceId"));

export type TFormbricksMappingsInput = {
  type: "formbricks_survey";
  mappings: TFeedbackSourceFormbricksMappingCreateInput[];
  surveyScopes: { surveyId: string; elementScope: TFeedbackSourceElementScope }[];
  /** Conservative summary for legacy readers. */
  elementScope: TFeedbackSourceElementScope;
};

export type TFieldMappingsInput = {
  type: "field";
  mappings: TFeedbackSourceFieldMappingCreateInput[];
};

export type TMappingsInput = TFormbricksMappingsInput | TFieldMappingsInput;

const insertSurveyMappings = async (
  tx: Prisma.TransactionClient,
  feedbackSourceId: string,
  workspaceId: string,
  input: TFormbricksMappingsInput
) => {
  // Write selections before mappings so the legacy insert trigger leaves them intact.
  await tx.feedbackSourceSurveyScope.createMany({
    data: input.surveyScopes.map(({ surveyId, elementScope }) => ({
      workspaceId,
      feedbackSourceId,
      surveyId,
      elementScope,
    })),
  });
  await tx.feedbackSourceFormbricksMapping.createMany({
    data: input.mappings.map(({ surveyId, elementId, hubFieldType, customFieldLabel }) => ({
      feedbackSourceId,
      workspaceId,
      surveyId,
      elementId,
      hubFieldType,
      customFieldLabel,
    })),
  });
};

export const createFeedbackSourceWithMappings = async (
  workspaceId: string,
  data: TFeedbackSourceCreateInput,
  mappingsInput?: TMappingsInput
): Promise<TFeedbackSourceWithMappings> => {
  validateInputs([workspaceId, ZId], [data, ZFeedbackSourceCreateInput]);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const feedbackSource = await tx.feedbackSource.create({
        data: {
          name: data.name,
          type: data.type,
          // Omitted by callers that do not set it, so Prisma applies the completedOnly default.
          importMode: data.importMode,
          workspaceId,
          feedbackDirectoryId: data.feedbackDirectoryId,
          createdBy: data.createdBy,
          // Only formbricks_survey sources have an element selection to scope; csv sources keep the
          // column's `specific` default, which reconciliation never reads for them.
          ...(mappingsInput?.type === "formbricks_survey"
            ? { elementScope: mappingsInput.elementScope }
            : {}),
        },
      });

      if (mappingsInput?.type === "formbricks_survey") {
        await assertSurveyAttachmentsAllowed(
          tx,
          feedbackSource.id,
          workspaceId,
          mappingsInput.surveyScopes.map(({ surveyId }) => surveyId)
        );
        await insertSurveyMappings(tx, feedbackSource.id, workspaceId, mappingsInput);
      } else if (mappingsInput?.type === "field") {
        await Promise.all(
          mappingsInput.mappings.map((mapping) =>
            tx.feedbackSourceFieldMapping.create({
              data: {
                feedbackSourceId: feedbackSource.id,
                workspaceId,
                sourceFieldId: mapping.sourceFieldId,
                targetFieldId: mapping.targetFieldId,
                staticValue: mapping.staticValue,
              },
            })
          )
        );
      }

      return tx.feedbackSource.findUniqueOrThrow({
        where: { id: feedbackSource.id },
        select: selectFeedbackSourceWithMappings,
      });
    });

    return mapFeedbackSourceWithMappings(result);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw mapUniqueConstraintError(error);
    }
    if (isPrismaKnownRequestError(error)) {
      if (isDirectoryWorkspaceFkViolation(error)) {
        logger.error(
          { workspaceId, feedbackDirectoryId: data.feedbackDirectoryId, code: error.code },
          "FeedbackSource create violated directory-workspace assignment FK"
        );
        throw new InvalidInputError("FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE");
      }
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};

export const updateFeedbackSourceWithMappings = async (
  feedbackSourceId: string,
  workspaceId: string,
  data: TFeedbackSourceUpdateInput,
  mappingsInput?: TMappingsInput
): Promise<TFeedbackSourceWithMappings> => {
  validateInputs([feedbackSourceId, ZId], [data, ZFeedbackSourceUpdateInput], [workspaceId, ZId]);

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Re-mapping repairs a source flagged by reconciliation. Respect an explicit status,
      // keep paused sources paused and never let CSV field changes clear a survey error.
      const clearsErrorStatus =
        mappingsInput?.type === "formbricks_survey" &&
        mappingsInput.mappings.length > 0 &&
        data.status === undefined;

      const source = await tx.feedbackSource.update({
        where: { id: feedbackSourceId, workspaceId },
        data: {
          name: data.name,
          status: data.status,
          importMode: data.importMode,
          lastSyncAt: data.lastSyncAt,
          // Serialize mapping-only edits on the parent row too.
          updatedAt: mappingsInput?.type === "formbricks_survey" ? new Date() : undefined,
        },
        select: { elementScope: true },
      });

      if (mappingsInput?.type === "formbricks_survey") {
        const where = {
          feedbackSourceId,
          workspaceId,
          surveyId: { in: mappingsInput.surveyScopes.map(({ surveyId }) => surveyId) },
        };
        await assertSurveyAttachmentsAllowed(tx, feedbackSourceId, workspaceId, where.surveyId.in);
        // Check before deleting mappings. Only a source that was already empty is being
        // replaced. Otherwise even an unmapped sibling must keep its tracking rule.
        await tx.feedbackSourceSurveyScope.deleteMany({
          where: {
            feedbackSourceId,
            workspaceId,
            OR: [{ surveyId: where.surveyId }, { feedbackSource: { formbricksMappings: { none: {} } } }],
          },
        });
        await tx.feedbackSourceFormbricksMapping.deleteMany({ where });
        await insertSurveyMappings(tx, feedbackSourceId, workspaceId, mappingsInput);

        // Update the legacy summary last. Updating it before the individual scopes lets the
        // deferred legacy trigger propagate an edit to siblings that shared the old scope.
        // Only change the parent when a mapped survey disagrees with its old value.
        // An unmapped survey may still hold a selection, but the trigger ignores it.
        if (source.elementScope !== mappingsInput.elementScope) {
          const hasCuratedSibling =
            mappingsInput.elementScope === "all" &&
            (await tx.feedbackSourceSurveyScope.findFirst({
              where: { feedbackSourceId, workspaceId, elementScope: "specific" },
              select: { surveyId: true },
            }));
          if (!hasCuratedSibling) {
            await tx.feedbackSource.update({
              where: { id: feedbackSourceId, workspaceId },
              data: { elementScope: mappingsInput.elementScope },
            });
          }
        }
      } else if (mappingsInput?.type === "field") {
        await tx.feedbackSourceFieldMapping.deleteMany({
          where: { feedbackSourceId, workspaceId },
        });

        await Promise.all(
          mappingsInput.mappings.map((mapping) =>
            tx.feedbackSourceFieldMapping.create({
              data: {
                feedbackSourceId,
                workspaceId,
                sourceFieldId: mapping.sourceFieldId,
                targetFieldId: mapping.targetFieldId,
                staticValue: mapping.staticValue,
              },
            })
          )
        );
      }

      if (clearsErrorStatus) {
        // updateMany, not update: putting `status: "error"` in a `where` would fail to match every
        // healthy source and throw P2025 on the normal save path. This must be a no-op unless the
        // source really was errored.
        await tx.feedbackSource.updateMany({
          where: { id: feedbackSourceId, workspaceId, status: "error" },
          data: { status: "active" },
        });
      }

      return tx.feedbackSource.findUniqueOrThrow({
        where: { id: feedbackSourceId, workspaceId },
        select: selectFeedbackSourceWithMappings,
      });
    });

    return mapFeedbackSourceWithMappings(result);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw mapUniqueConstraintError(error);
    }
    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("FeedbackSource", feedbackSourceId);
    }
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};
