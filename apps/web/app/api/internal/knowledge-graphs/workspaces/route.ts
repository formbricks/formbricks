import { z } from "zod";
import {
  authorizeKnowledgeGraphOrganization,
  runKnowledgeGraphOperation,
} from "@/app/api/v3/knowledge-graphs/lib/access";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { successResponse } from "@/app/api/v3/lib/response";
import { getKnowledgeGraphWorkspaces } from "@/modules/ee/knowledge-graphs/lib/workspace-assignments";

export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: z.strictObject({ organizationId: z.cuid2() }) },
  handler: ({ parsedInput, ...context }) =>
    runKnowledgeGraphOperation(context, "knowledgeGraphs.workspaces", async () => {
      const access = await authorizeKnowledgeGraphOrganization(
        context,
        parsedInput.query.organizationId,
        "create"
      );
      if (access instanceof Response) return access;
      return successResponse(await getKnowledgeGraphWorkspaces(access.organizationId), {
        requestId: context.requestId,
      });
    }),
});
