import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { type TIngestFlag, mergeIngestFlags } from "@formbricks/types/embedded-data-ingest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import {
  TClientResponseUpdateInput,
  TResponse,
  ZClientResponseUpdateInput,
} from "@formbricks/types/responses";
import { TTag } from "@formbricks/types/tags";
import { loggableError } from "@/lib/utils/loggable-error";
import { hasPrismaErrorCode } from "@/lib/utils/prisma-error";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { reduceQuotaLimits } from "@/modules/ee/quotas/lib/quotas";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { enqueueReplacedSignatureFileCleanup } from "@/modules/storage/lib/replaced-signature-files";
import { collectResponseFileUrls, getSurveyUploadElementIds } from "@/modules/storage/utils";
import { deleteDisplay } from "../display/service";
import { validateInputs } from "../utils/validate";
import { calBookingsForAnswers } from "./cal-bookings";
import { validateCollectedChoiceIds } from "./choice-provenance";
import { withoutNotShownAnswers } from "./not-shown-answers";
import { getResponseContact, responseSelection } from "./response-selection";
import { calculateTtcTotal, normalizeResponseLanguage } from "./utils";

/**
 * Locks a response row for the rest of `tx` and returns its `finished` flag, or `null` when the workspace has
 * no such response. Scoped through the response's survey, so a caller holding another workspace's response
 * id can neither lock nor read it. A check that guards a response write belongs on this result: under the lock, no other write can
 * commit between the check and the write, and the read in `updateResponse` that follows sees the latest
 * committed row, so its merge of `data`/`variables`/`ttc` cannot drop a concurrent update's keys.
 *
 * FOR NO KEY UPDATE rather than FOR UPDATE: the update never changes the key, and the weaker lock does not
 * conflict with the FOR KEY SHARE that inserts referencing this row take (quota links, tags, notes).
 */
export const lockResponseForUpdate = async (
  tx: Prisma.TransactionClient,
  { responseId, workspaceId }: { responseId: string; workspaceId: string }
): Promise<{ finished: boolean; inviteId: string | null } | null> => {
  const [locked] = await tx.$queryRaw<{ finished: boolean; inviteId: string | null }[]>`
    SELECT r."finished", r."inviteId"
    FROM "Response" r
    JOIN "Survey" s ON s."id" = r."surveyId"
    WHERE r."id" = ${responseId} AND s."workspaceId" = ${workspaceId}
    FOR NO KEY UPDATE OF r
  `;
  return locked ?? null;
};

/**
 * `ingestFlags` is the Embedded Data ingest contract's verdict on `responseInput.data` (ENG-1845),
 * computed server-side by the caller and passed separately so it can never arrive from the client.
 *
 * Omitting it leaves the stored column untouched — the authenticated management routes update a
 * response without running the contract, and must not clear what a client ingest wrote. Passing it
 * unions by key: a key this payload rewrote takes its new verdict, including none at all, so a value
 * corrected on a later block stops being flagged.
 */

export const updateResponse = async (
  responseId: string,
  // `TResponseUpdateInput` plus the survey's not-shown record, which only the client route parses; the
  // management routes parse `ZResponseUpdateInput`, so theirs never carries one.
  responseInput: TClientResponseUpdateInput,
  tx?: Prisma.TransactionClient,
  ingestFlags?: readonly TIngestFlag[]
): Promise<TResponse> => {
  validateInputs([responseId, ZId], [responseInput, ZClientResponseUpdateInput]);
  try {
    const prismaClient = tx ?? prisma;
    // use direct prisma call to avoid cache issues
    const currentResponse = await prismaClient.response.findUnique({
      where: {
        id: responseId,
      },
      // `ingestFlags` is read here and nowhere else: it is not part of `responseSelection`, so it
      // stays off every response this module returns rather than riding along into API payloads that
      // never declared it. `calBookings` is read for the same reason: only to merge into.
      select: { ...responseSelection, ingestFlags: true, calBookings: true },
    });

    if (!currentResponse) {
      throw new ResourceNotFoundError("Response", responseId);
    }

    // merge data object. The survey sends its whole not-shown record with every update (ENG-6936,
    // ADR 0029): it replaces the stored one, and an answer to anything it lists is removed, so an item
    // that ended up hidden after Back or a changed answer keeps no stale answer.
    const data = await withoutNotShownAnswers(
      prismaClient,
      currentResponse.surveyId,
      responseInput.notShown,
      { ...currentResponse.data, ...responseInput.data }
    );
    // merge ttc object (similar to data) to preserve TTC from previous blocks
    const currentTtc = currentResponse.ttc;
    const mergedTtc = responseInput.ttc
      ? {
          ...currentTtc,
          ...responseInput.ttc,
        }
      : currentTtc;
    // Calculate total only when finished
    const ttc = responseInput.finished ? calculateTtcTotal(mergedTtc) : mergedTtc;
    // Canonicalize on write (ENG-1067), same as response creation — see normalizeResponseLanguage.
    const language = normalizeResponseLanguage(responseInput.language);
    const variables = {
      ...currentResponse.variables,
      ...responseInput.variables,
    };
    const mergedIngestFlags =
      ingestFlags === undefined
        ? undefined
        : mergeIngestFlags(currentResponse.ingestFlags ?? [], {
            data: responseInput.data ?? {},
            flags: ingestFlags,
          });
    // By Question ID, like `data`: a booking this payload carries replaces that question's stored one, and
    // the other questions' bookings stay. Nothing in the payload leaves the column untouched.
    // Bookings follow their answers: one whose answer the not-shown filter just removed goes too, even
    // when this update carries no booking of its own.
    const storedCalBookings = currentResponse.calBookings ?? {};
    const mergedCalBookings = calBookingsForAnswers(
      { ...storedCalBookings, ...responseInput.calBookings },
      data
    );
    const calBookingsChanged =
      responseInput.calBookings !== undefined ||
      Object.keys(mergedCalBookings).length !== Object.keys(storedCalBookings).length;

    const previousChoiceIds = currentResponse.meta?.choiceIds;
    const updateChoiceIds = previousChoiceIds !== undefined || responseInput.choiceIds !== undefined;
    const validatedChoiceIds = await validateCollectedChoiceIds(
      prismaClient,
      currentResponse.surveyId,
      responseInput.data ?? {},
      responseInput.choiceIds
    );
    const choiceIds = mergeResponseChoiceIds(
      previousChoiceIds,
      responseInput.data ?? {},
      validatedChoiceIds,
      data
    );

    const responsePrisma = await prismaClient.response.update({
      where: {
        id: responseId,
      },
      data: {
        finished: responseInput.finished,
        endingId: responseInput.endingId,
        data,
        ttc,
        language,
        variables,
        ...(responseInput.notShown !== undefined && { notShown: responseInput.notShown }),
        // Written whenever the contract ran, empty included — see `buildPrismaResponseData` for why
        // `null` has to stay reserved for "no ingest boundary has written this".
        ...(mergedIngestFlags !== undefined && { ingestFlags: mergedIngestFlags }),
        ...(calBookingsChanged && { calBookings: mergedCalBookings }),
        ...(updateChoiceIds && { meta: { ...currentResponse.meta, choiceIds } }),
      },
      select: responseSelection,
    });

    // After the write, on the same client: in the callers' transaction a failed update queues nothing,
    // and a failed queueing rolls the update back, as for a delete. `currentResponse` is the row this
    // update read, so a signature it replaces is compared against what was really stored.
    if (responseInput.data) {
      await enqueueReplacedSignatureFileCleanup(
        prismaClient,
        { surveyId: currentResponse.surveyId, previousData: currentResponse.data, nextData: data },
        { bestEffort: !tx }
      );
    }

    const response: TResponse = {
      ...responsePrisma,
      contact: getResponseContact(responsePrisma),
      tags: responsePrisma.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
    };

    return response;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (hasPrismaErrorCode(error, PrismaErrorType.RelatedRecordNotFound, PrismaErrorType.RecordNotFound)) {
        throw new ResourceNotFoundError("Response", responseId);
      }

      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const deleteResponse = async (
  responseId: string,
  decrementQuotas: boolean = false
): Promise<TResponse> => {
  validateInputs([responseId, ZId]);
  try {
    const { response: txResponse, drainNowIds } = await prisma.$transaction(async (tx) => {
      const responsePrisma = await tx.response.delete({
        where: {
          id: responseId,
        },
        select: {
          ...responseSelection,
          quotaLinks: {
            where: {
              status: "screenedIn",
            },
            include: {
              quota: {
                select: {
                  id: true,
                },
              },
            },
          },
        },
      });

      const { quotaLinks, ...responseWithoutQuotas } = responsePrisma;

      const response: TResponse = {
        ...responseWithoutQuotas,
        contact: getResponseContact(responsePrisma),
        tags: responseWithoutQuotas.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
      };

      if (response.displayId) {
        await deleteDisplay(response.displayId, tx);
      }

      if (decrementQuotas) {
        const quotaIds = quotaLinks?.map((link) => link.quota.id) ?? [];
        await reduceQuotaLimits(quotaIds, tx);
      }

      await requestEmailAuditErasureRequired({ responseId }, tx);

      const survey = await tx.survey.findUnique({
        where: { id: response.surveyId },
        select: {
          blocks: true,
          questions: true,
          workspaceId: true,
          workspace: { select: { organizationId: true } },
        },
      });
      if (!survey) return { response, drainNowIds: [] };

      const fileUrls = collectResponseFileUrls(
        response.data,
        getSurveyUploadElementIds({ blocks: survey.blocks, questions: survey.questions }),
        response.surveyId
      );
      const { drainNowIds: queuedIds } = await enqueueResponsesDeletionCleanups(tx, {
        organizationId: survey.workspace.organizationId,
        workspaceId: survey.workspaceId,
        surveys: [{ surveyId: response.surveyId, responseIds: [responseId], fileUrls }],
      });

      return { response, drainNowIds: queuedIds };
    });

    try {
      await drainDeletionCleanups({ ids: drainNowIds });
    } catch (error) {
      logger.error(
        { err: loggableError(error), responseId },
        "Deferred deleted response file cleanup to the drain job"
      );
    }

    return txResponse;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};
