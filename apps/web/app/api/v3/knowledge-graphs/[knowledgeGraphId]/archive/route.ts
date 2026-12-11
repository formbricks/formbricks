import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { archiveV3KnowledgeGraph, getV3KnowledgeGraphArchiveImpact } from "../../lib/operations";
import {
  ZKnowledgeGraphArchiveBody,
  ZKnowledgeGraphEmptyQuery,
  ZKnowledgeGraphParams,
} from "../../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  schemas: { params: ZKnowledgeGraphParams, query: ZKnowledgeGraphEmptyQuery },
  handler: ({ parsedInput, ...context }) =>
    getV3KnowledgeGraphArchiveImpact({ ...context, ...parsedInput.params }),
});
export const POST = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  action: "archived",
  targetType: "knowledgeGraph",
  schemas: {
    params: ZKnowledgeGraphParams,
    query: ZKnowledgeGraphEmptyQuery,
    body: ZKnowledgeGraphArchiveBody,
  },
  handler: ({ parsedInput, ...context }) =>
    archiveV3KnowledgeGraph({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
