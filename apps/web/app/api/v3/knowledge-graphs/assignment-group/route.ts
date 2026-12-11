import { zKnowledgeGraphGroupReassignRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { reassignV3KnowledgeGraphAssignmentGroup } from "../lib/assignment-operations";
import { ZKnowledgeGraphListQuery } from "../lib/schemas";

export const PATCH = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  action: "updated",
  targetType: "knowledgeGraph",
  schemas: { query: ZKnowledgeGraphListQuery, body: zKnowledgeGraphGroupReassignRequest },
  handler: ({ parsedInput, ...context }) =>
    reassignV3KnowledgeGraphAssignmentGroup({ ...context, ...parsedInput.query, body: parsedInput.body }),
});
