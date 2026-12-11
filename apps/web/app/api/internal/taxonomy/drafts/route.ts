import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { createV3TaxonomyDraft, getCurrentV3TaxonomyDraft } from "./lib/operations";
import { ZCreateDraft, ZDraftScope } from "./schemas";

export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZDraftScope },
  handler: ({ parsedInput, ...context }) => getCurrentV3TaxonomyDraft({ ...context, ...parsedInput.query }),
});
export const POST = withV3ApiWrapper({
  auth: "session",
  action: "created",
  targetType: "taxonomyTopic",
  schemas: { body: ZCreateDraft },
  handler: ({ parsedInput, ...context }) =>
    createV3TaxonomyDraft({ ...context, ...parsedInput.body, body: parsedInput.body }),
});
