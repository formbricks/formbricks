import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { resumeV3TaxonomyDraft } from "../../lib/action-operations";
import { ZDraftParams, ZResumeDraft } from "../../schemas";

export const POST = withV3ApiWrapper({
  auth: "session",
  action: "updated",
  targetType: "taxonomyTopic",
  schemas: { params: ZDraftParams, body: ZResumeDraft },
  handler: ({ parsedInput, ...context }) =>
    resumeV3TaxonomyDraft({ ...context, ...parsedInput.body, ...parsedInput.params, body: parsedInput.body }),
});
