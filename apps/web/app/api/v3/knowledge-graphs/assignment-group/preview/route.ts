import { zKnowledgeGraphGroupPreviewRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { previewV3KnowledgeGraphAssignmentGroup } from "../../lib/assignment-operations";
import { ZKnowledgeGraphListQuery } from "../../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  allowKnowledgeGraphOnlyApiKey: true,
  schemas: { query: ZKnowledgeGraphListQuery, body: zKnowledgeGraphGroupPreviewRequest },
  handler: ({ parsedInput, ...context }) =>
    previewV3KnowledgeGraphAssignmentGroup({ ...context, ...parsedInput.query, body: parsedInput.body }),
});
