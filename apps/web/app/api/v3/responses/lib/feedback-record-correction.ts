import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseData, TResponseMeta, TResponseOutcome } from "@formbricks/types/responses";

/**
 * What a patch of a response owes its Feedback Records in the Hub. Only `responseFinished` publishes them, and
 * v3 sends that event on the transition to finished, never for a correction after it.
 */

type TPatchedFields = {
  finished?: boolean;
  data?: unknown;
  variables?: unknown;
  language?: unknown;
  endingId?: unknown;
};

/**
 * Whether the Hub cleanup has to bring the response's Feedback Records up to date after this patch: it left
 * the response finished (`updated.finished`, a full quota that ends the survey included) and wrote something a record is built from (`tagIds` and `outcome` are not).
 *
 * A patch that finishes the response counts too, although `responseFinished` follows it: the event adds and
 * updates records but never deletes one, and a response corrected while it was reopened can have records of an
 * answer it no longer holds. A Low quality response has no records until a restore rebuilds them, and a
 * survey no feedback source maps has none at all, so neither pays for a cleanup.
 */
export const needsFeedbackRecordCleanup = async (
  tx: Prisma.TransactionClient,
  patch: TPatchedFields,
  updated: { finished: boolean; outcome: TResponseOutcome | null },
  survey: { id: string; workspaceId: string }
): Promise<boolean> => {
  const written = [patch.finished, patch.data, patch.variables, patch.language, patch.endingId];
  if (
    !updated.finished ||
    updated.outcome === "lowQuality" ||
    written.every((value) => value === undefined)
  ) {
    return false;
  }
  const mapping = await tx.feedbackSourceFormbricksMapping.findFirst({
    where: { surveyId: survey.id, workspaceId: survey.workspaceId },
    select: { id: true },
  });
  return mapping !== null;
};

/**
 * The `meta` column to write once `data` replaces the stored answers, or nothing when it stays as it is.
 *
 * `meta.choiceIds` says which options the respondent picked and wins over the answer's text wherever both are
 * read, so an answer the patch changed must lose its ids or it keeps reading as the old option. An answer the
 * patch repeats unchanged keeps them: `data` always carries the whole map.
 */
export const metaAfterReplace = (
  stored: { data: TResponseData; meta: TResponseMeta | null } | null,
  data: TResponseData | undefined
): { meta?: TResponseMeta } => {
  const previousIds = stored?.meta?.choiceIds;
  if (!stored || !data || previousIds === undefined) return {};

  const changed = Object.fromEntries(
    Object.entries(data).filter(
      ([elementId, answer]) => JSON.stringify(answer) !== JSON.stringify(stored.data[elementId])
    )
  );
  const choiceIds = mergeResponseChoiceIds(previousIds, changed, undefined, data);
  if (Object.keys(choiceIds).length === Object.keys(previousIds).length) return {};
  return { meta: { ...stored.meta, choiceIds } };
};
