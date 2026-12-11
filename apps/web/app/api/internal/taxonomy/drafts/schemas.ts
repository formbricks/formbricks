import { z } from "zod";
import { zGetTaxonomyTopicsV3Query } from "@formbricks/api-v3-schemas";

export const ZDraftScope = zGetTaxonomyTopicsV3Query.strict();
export const ZCreateDraft = ZDraftScope.extend({
  treeId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  mutationId: z.uuid(),
});
export const ZDraftAction = ZDraftScope.extend({ mutationId: z.uuid() });
export const ZDraftParams = z.strictObject({ draftId: z.uuid() });
export const ZResumeDraft = ZDraftAction.extend({ expectedRevision: z.number().int().positive() });
