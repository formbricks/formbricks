import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import {
  readKnowledgeGraphCredentialOperation,
  updateKnowledgeGraphCredentialOperation,
} from "../../lib/operations";
import { ZGraphCredentialBody, ZGraphCredentialParams, ZGraphCredentialQuery } from "../../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZGraphCredentialParams, query: ZGraphCredentialQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    readKnowledgeGraphCredentialOperation({
      authentication,
      ...parsedInput.params,
      ...parsedInput.query,
      requestId,
      instance,
    }),
});

export const PATCH = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZGraphCredentialParams, query: ZGraphCredentialQuery, body: ZGraphCredentialBody },
  action: "updated",
  targetType: "organization",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    updateKnowledgeGraphCredentialOperation({
      authentication,
      ...parsedInput.params,
      organizationId: parsedInput.query.organizationId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});
