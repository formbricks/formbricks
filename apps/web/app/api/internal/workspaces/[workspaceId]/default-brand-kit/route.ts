import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZWorkspaceIdParams } from "../../schemas";
import { setWorkspaceDefaultBrandKitOperation } from "./lib/operations";
import { ZWorkspaceDefaultBrandKitBody } from "./schemas";

/** `PUT /api/internal/workspaces/{workspaceId}/default-brand-kit`: the Appearance page's kit picker. */
export const PUT = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZWorkspaceIdParams, body: ZWorkspaceDefaultBrandKitBody },
  action: "updated",
  targetType: "workspace",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    setWorkspaceDefaultBrandKitOperation({
      authentication,
      workspaceId: parsedInput.params.workspaceId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});
