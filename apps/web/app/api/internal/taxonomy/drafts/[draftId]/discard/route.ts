import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { decideV3TaxonomyDraft } from "../../lib/action-operations";
import { ZDraftAction, ZDraftParams } from "../../schemas";

export const POST = withV3ApiWrapper({
  auth: "session",
  action: "updated",
  targetType: "taxonomyTopic",
  schemas: { params: ZDraftParams, body: ZDraftAction },
  handler: ({ parsedInput, ...context }) =>
    decideV3TaxonomyDraft(
      { ...context, ...parsedInput.body, ...parsedInput.params, body: parsedInput.body },
      "discard"
    ),
});
