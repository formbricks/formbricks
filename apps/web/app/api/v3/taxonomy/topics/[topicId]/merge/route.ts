import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZMergeTopicBody, ZTopicParams } from "../../../lib/schemas";
import { mergeV3TaxonomyTopic } from "../../../lib/topic-operations";

export const POST = withV3ApiWrapper({
  action: "merged",
  targetType: "taxonomyTopic",
  auth: "both",
  schemas: { params: ZTopicParams, body: ZMergeTopicBody },
  handler: ({ parsedInput, ...context }) =>
    mergeV3TaxonomyTopic({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
