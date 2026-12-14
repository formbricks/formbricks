import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZMoveTopicBody, ZTopicParams } from "../../../lib/schemas";
import { moveV3TaxonomyTopic } from "../../../lib/topic-operations";

export const POST = withV3ApiWrapper({
  action: "updated",
  targetType: "taxonomyTopic",
  auth: "both",
  schemas: { params: ZTopicParams, body: ZMoveTopicBody },
  handler: ({ parsedInput, ...context }) =>
    moveV3TaxonomyTopic({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
