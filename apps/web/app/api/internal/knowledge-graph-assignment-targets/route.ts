import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listKnowledgeGraphAssignmentTargetsOperation } from "./operations";
import { ZKnowledgeGraphAssignmentTargetsQuery } from "./schemas";

export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZKnowledgeGraphAssignmentTargetsQuery },
  handler: ({ authentication, parsedInput, requestId, instance }) =>
    listKnowledgeGraphAssignmentTargetsOperation({
      authentication,
      ...parsedInput.query,
      requestId,
      instance,
    }),
});
