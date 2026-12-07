import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { createV3KnowledgeGraph, listV3KnowledgeGraphs } from "./lib/operations";
import { ZKnowledgeGraphCreateBody, ZKnowledgeGraphListQuery } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  schemas: { query: ZKnowledgeGraphListQuery },
  handler: ({ parsedInput, ...context }) => listV3KnowledgeGraphs({ ...context, ...parsedInput.query }),
});
export const POST = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  action: "created",
  targetType: "knowledgeGraph",
  schemas: { query: ZKnowledgeGraphListQuery, body: ZKnowledgeGraphCreateBody },
  handler: ({ parsedInput, ...context }) =>
    createV3KnowledgeGraph({ ...context, ...parsedInput.query, body: parsedInput.body }),
});
