import { z } from "zod";

/** A Hub feedback record id. */
export const ZFeedbackRecordId = z.uuid();

/** What a batch-delete request removed and what it left untouched. */
export type TFeedbackRecordBatchDeleteResult = {
  deletedCount: number;
  deletedIds: string[];
  notDeletedIds: string[];
};
