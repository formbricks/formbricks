import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listKnowledgeGraphCredentialOptionsOperation } from "../lib/options";
import { ZGraphCredentialOptionsQuery } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZGraphCredentialOptionsQuery },
  handler: ({ authentication, parsedInput, requestId, instance }) =>
    listKnowledgeGraphCredentialOptionsOperation({
      authentication,
      ...parsedInput.query,
      requestId,
      instance,
    }),
});
