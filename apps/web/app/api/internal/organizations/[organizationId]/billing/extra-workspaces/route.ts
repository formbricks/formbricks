import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { ZOrganizationIdParams } from "../../../schemas";
import { changeExtraWorkspacesOperation } from "../lib/extra-workspace-operations";
import { ZBillingExtraWorkspacesBody } from "../schemas";

/** `PUT /api/internal/organizations/{organizationId}/billing/extra-workspaces`: set the number of extra workspaces on Pro. Takes an `Idempotency-Key`. */
export const PUT = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZOrganizationIdParams, query: ZV3EmptyQuery, body: ZBillingExtraWorkspacesBody },
  action: "subscriptionAccessed",
  targetType: "organization",
  handler: async ({ req, authentication, parsedInput, requestId, instance, auditLog }) =>
    changeExtraWorkspacesOperation({
      req,
      authentication,
      organizationId: parsedInput.params.organizationId,
      requestId,
      instance,
      auditLog,
      body: parsedInput.body,
    }),
});
