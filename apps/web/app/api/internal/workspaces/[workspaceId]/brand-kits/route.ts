import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZWorkspaceIdParams } from "../../schemas";
import { listWorkspaceBrandKitsOperation } from "./lib/operations";

/** `GET /api/internal/workspaces/{workspaceId}/brand-kits`: the kits a picker in the workspace offers. */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZWorkspaceIdParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listWorkspaceBrandKitsOperation({
      authentication,
      workspaceId: parsedInput.params.workspaceId,
      requestId,
      instance,
    }),
});
