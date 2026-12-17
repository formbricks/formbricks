import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZRemoveTopicBody, ZRenameTopicBody, ZTopicParams } from "../../lib/schemas";
import { removeV3TaxonomyTopic, renameV3TaxonomyTopic } from "../../lib/topic-operations";

export const PATCH = withV3ApiWrapper({
  action: "updated",
  targetType: "taxonomyTopic",
  auth: "both",
  schemas: { params: ZTopicParams, body: ZRenameTopicBody },
  handler: ({ parsedInput, ...context }) =>
    renameV3TaxonomyTopic({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
export const DELETE = withV3ApiWrapper({
  action: "deleted",
  targetType: "taxonomyTopic",
  auth: "both",
  schemas: { params: ZTopicParams, body: ZRemoveTopicBody },
  handler: ({ parsedInput, ...context }) =>
    removeV3TaxonomyTopic({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
