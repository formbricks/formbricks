import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZCreateTopicBody, ZTopicTreeQuery } from "../lib/schemas";
import { createV3TaxonomyTopic, getV3TaxonomyTopics } from "../lib/topic-operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { query: ZTopicTreeQuery },
  handler: ({ parsedInput, ...context }) => getV3TaxonomyTopics({ ...context, ...parsedInput.query }),
});

export const POST = withV3ApiWrapper({
  action: "created",
  targetType: "taxonomyTopic",
  auth: "both",
  schemas: { body: ZCreateTopicBody },
  handler: ({ parsedInput, ...context }) => createV3TaxonomyTopic({ ...context, body: parsedInput.body }),
});
