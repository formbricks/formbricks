import { setV3KnowledgeGraphDefault } from "@/app/api/v3/knowledge-graphs/lib/operations";
import { ZKnowledgeGraphEmptyQuery, ZKnowledgeGraphParams } from "@/app/api/v3/knowledge-graphs/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZSetDefaultKnowledgeGraphInput } from "@/modules/ee/knowledge-graphs/lib/schemas";

/** `POST /api/internal/knowledge-graphs/{id}/default`: make this graph the organization's default. */
export const POST = withV3ApiWrapper({
  auth: "session",
  action: "updated",
  targetType: "knowledgeGraph",
  schemas: {
    params: ZKnowledgeGraphParams,
    query: ZKnowledgeGraphEmptyQuery,
    body: ZSetDefaultKnowledgeGraphInput,
  },
  handler: ({ parsedInput, ...context }) =>
    setV3KnowledgeGraphDefault({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
