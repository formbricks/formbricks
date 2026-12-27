import "server-only";
import { prisma } from "@formbricks/database";
import { handleFeedbackSourcePipeline } from "@/lib/feedback-source/pipeline-handler";
import type { TFeedbackRecordSurvey } from "@/lib/feedback-source/transform";
import { getResponseSnapshotForPipeline } from "@/lib/response/service";
import { enqueueResponseOutcomeCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { measurePipelineSink } from "./sink-metrics";

/**
 * Publish a finished response's Feedback Records, from the response as it is now rather than the job's copy.
 *
 * The copy is as old as the event: a partial marked Low quality and then finished by the respondent still
 * says "no outcome" there (ENG-6785), and an answer corrected since would be put back to its old value in the
 * Hub. A response deleted or reopened since publishes nothing (finishing it again sends its own event), and one
 * that can't be read throws, which publishes nothing
 * either rather than risking a Low quality response's records; a restore, or the historical import, brings
 * them back.
 *
 * A change that commits while the Hub is being written to may have been synced already and overwritten here.
 * The version is read again afterwards, and a response that moved is left to the Hub cleanup, which rebuilds
 * the records from its current state on its next drain.
 */
export const publishFeedbackRecords = async ({
  responseId,
  survey,
  workspaceId,
  organizationId,
}: {
  responseId: string;
  survey: TFeedbackRecordSurvey;
  workspaceId: string;
  organizationId: string;
}): Promise<void> => {
  const response = await getResponseSnapshotForPipeline(responseId);
  if (!response?.finished || response.outcome === "lowQuality") return;

  const outcome = await measurePipelineSink(
    "feedback_source",
    () => handleFeedbackSourcePipeline(response, survey, workspaceId),
    (result) => result
  );
  if (outcome === "skipped") return;

  const now = await prisma.response.findUnique({ where: { id: responseId }, select: { updatedAt: true } });
  if (!now || now.updatedAt.getTime() === response.updatedAt.getTime()) return;
  await prisma.$transaction((tx) =>
    enqueueResponseOutcomeCleanups(tx, {
      organizationId,
      workspaceId,
      changes: [{ id: responseId, surveyId: survey.id }],
    })
  );
};
