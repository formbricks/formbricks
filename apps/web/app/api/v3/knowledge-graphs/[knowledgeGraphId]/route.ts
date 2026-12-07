import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3KnowledgeGraph, updateV3KnowledgeGraph } from "../lib/operations";
import { ZKnowledgeGraphEmptyQuery, ZKnowledgeGraphParams, ZKnowledgeGraphUpdateBody } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  schemas: { params: ZKnowledgeGraphParams, query: ZKnowledgeGraphEmptyQuery },
  handler: ({ parsedInput, ...context }) => getV3KnowledgeGraph({ ...context, ...parsedInput.params }),
});
export const PATCH = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  action: "updated",
  targetType: "knowledgeGraph",
  schemas: {
    params: ZKnowledgeGraphParams,
    query: ZKnowledgeGraphEmptyQuery,
    body: ZKnowledgeGraphUpdateBody,
  },
  handler: ({ parsedInput, ...context }) =>
    updateV3KnowledgeGraph({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
