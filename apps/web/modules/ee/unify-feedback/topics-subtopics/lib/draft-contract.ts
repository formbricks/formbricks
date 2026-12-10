import { z } from "zod";
import { zTopicProcessingJob, zTopicTree } from "@formbricks/api-v3-schemas";

export const ZTopicDraft = z.strictObject({
  id: z.uuid(),
  run_id: z.uuid(),
  base_run_id: z.uuid(),
  base_tree_id: z.uuid(),
  base_revision: z.number().int().positive(),
  job_id: z.uuid(),
  state: z.enum(["building", "ready", "applying", "applied", "discarded", "failed", "stale"]),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});
export const ZPrivateTopicJob = zTopicProcessingJob.extend({ kind: z.enum(["draft", "draft_catchup"]) });
export const ZTopicDraftReview = z.strictObject({
  requires_rebuild: z.boolean(),
  draft: ZTopicDraft,
  job: ZPrivateTopicJob,
  tree: zTopicTree.nullable(),
});
export type TTopicDraft = z.infer<typeof ZTopicDraft>;
export type TTopicDraftReview = z.infer<typeof ZTopicDraftReview>;
