import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { getIngestedStorageKeys } from "@formbricks/types/embedded-data-fields";
import type { TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import type { TResponseData, TResponseMeta } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { writeResponsesOutcomeInTx } from "@/app/api/v3/responses/lib/outcome-write";
import { lockResponseForUpdate } from "@/lib/response/service";
import { omitKeys, pickKeys } from "@/lib/utils/object";
import { enqueueResponseFilesDeletionCleanup } from "@/modules/deletion-cleanup/lib/enqueue";
import { snapshotQuotaLinks, updateQuotaCounters } from "@/modules/ee/quotas/lib/quota-counter";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { collectResponseFileUrls, getSurveyUploadElementIds } from "@/modules/storage/utils";
import { SurveyInviteWriteRefusedError, assertSurveyInviteUpdate } from "./response-writes";

/** Gives back the places the deleted answers took in the survey's quotas; the next save screens again. */
const releaseQuotas = async (tx: Prisma.TransactionClient, responseId: string): Promise<void> => {
  await snapshotQuotaLinks(tx, responseId);
  await tx.responseQuotaLink.deleteMany({ where: { responseId } });
  await updateQuotaCounters(tx, responseId, false, true);
};

/**
 * Restart on an invite (ADR 0122): deletes the answers of its one response and all that was made from them,
 * their uploaded files included. What didn't come from an answer stays: the invite and its contact, the
 * Embedded Data the response started with, its Display and its tags. False when the response was finished or
 * deleted, or the invite revoked, since the caller's check.
 */
export const emptySurveyInviteResponse = async ({
  inviteId,
  responseId,
  survey,
}: {
  inviteId: string;
  responseId: string;
  survey: TSurvey;
}): Promise<boolean> => {
  const { workspaceId } = survey;
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await lockResponseForUpdate(tx, { responseId, workspaceId });
      if (!locked || locked.finished) return false;
      await assertSurveyInviteUpdate(tx, {
        lockedInviteId: locked.inviteId,
        tokenInviteId: inviteId,
        hasToken: true,
        survey: { ...survey, archivedAt: survey.archivedAt ?? null },
        workspaceId,
      });

      const stored = await tx.response.findUniqueOrThrow({
        where: { id: responseId },
        select: { data: true, meta: true, ingestFlags: true },
      });
      const data = stored.data as TResponseData;
      const keptKeys = new Set(getIngestedStorageKeys(survey));
      const flags = stored.ingestFlags as TIngestFlag[] | null;
      const { choiceIds: _choiceIds, ...meta } = stored.meta as TResponseMeta;

      await tx.response.update({
        where: { id: responseId },
        data: {
          data: pickKeys(data, keptKeys),
          ...(flags && { ingestFlags: flags.filter(({ key }) => keptKeys.has(key)) }),
          meta,
          variables: {},
          ttc: {},
          language: null,
          endingId: null,
          notShown: Prisma.DbNull,
          calBookings: Prisma.DbNull,
        },
        select: { id: true },
      });
      await releaseQuotas(tx, responseId);
      // A Low quality mark judged the deleted answers, whoever set it.
      await writeResponsesOutcomeInTx(tx, [responseId], null, { workspaceId });
      await requestEmailAuditErasureRequired({ responseId }, tx);

      const { organizationId } = await tx.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { organizationId: true },
      });
      await enqueueResponseFilesDeletionCleanup(tx, {
        organizationId,
        workspaceId,
        surveyId: survey.id,
        fileUrls: collectResponseFileUrls(
          omitKeys(data, keptKeys),
          getSurveyUploadElementIds(survey),
          survey.id
        ),
      });
      return true;
    });
  } catch (error) {
    if (error instanceof SurveyInviteWriteRefusedError) return false;
    throw error;
  }
};
