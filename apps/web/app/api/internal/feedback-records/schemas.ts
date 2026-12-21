import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { IDENTIFIER_MAX_LENGTH } from "@/app/api/internal/lib/limits";
import { FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS } from "@/modules/ee/unify-feedback/lib/limits";
import { ZFeedbackRecordId } from "@/modules/ee/unify-feedback/types";

export const ZFeedbackRecordParams = z.object({ recordId: ZFeedbackRecordId }).strict();

/** A record is reached through a workspace: one its dataset is assigned to. */
export const ZFeedbackRecordWorkspaceQuery = z.object({ workspaceId: ZId }).strict();

const NIL_FEEDBACK_RECORD_ID = "00000000-0000-0000-0000-000000000000";

const ZBatchDeleteFeedbackRecordId = z
  .string()
  .max(36)
  .transform((id) => id.toLowerCase())
  .pipe(ZFeedbackRecordId)
  .refine((id) => id !== NIL_FEEDBACK_RECORD_ID, {
    message: "Feedback record ids must not be the nil UUID",
  });

/**
 * Up to `FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS` unique feedback record ids to delete in one request.
 * `datasetIds`, when given, names the datasets the ids live in, so the delete calls the Hub only for
 * those; without it every dataset assigned to the workspace is tried. It narrows the work, never the
 * authorization: each named dataset must still be one the caller may use in the workspace.
 */
export const ZFeedbackRecordBatchDeleteBody = z
  .object({
    ids: z
      .array(ZBatchDeleteFeedbackRecordId)
      .min(1)
      .max(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Feedback record ids must be unique",
      }),
    datasetIds: z
      .array(z.string().max(IDENTIFIER_MAX_LENGTH).pipe(ZId))
      .min(1)
      .max(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS)
      .refine((datasetIds) => new Set(datasetIds).size === datasetIds.length, {
        message: "Dataset ids must be unique",
      })
      .optional(),
  })
  .strict();

/** Records' `user_id`s resolved in one lookup: a page of records holds at most this many. */
export const CONTACT_LOOKUP_USER_IDS_MAX = 1000;

/**
 * Up to `CONTACT_LOOKUP_USER_IDS_MAX` records' `user_id`s to resolve to this workspace's contacts. The Hub
 * stores a `user_id` of at most 255 characters, so a longer one can't come from a record.
 */
export const ZFeedbackRecordContactLookupBody = z
  .object({ userIds: z.array(z.string().max(IDENTIFIER_MAX_LENGTH)).max(CONTACT_LOOKUP_USER_IDS_MAX) })
  .strict();
