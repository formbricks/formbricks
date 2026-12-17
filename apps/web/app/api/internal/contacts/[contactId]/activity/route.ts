import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listContactActivityOperation } from "../../lib/operations";
import { ZContactActivityQuery, ZContactParams } from "../../schemas";

/**
 * `GET /api/internal/contacts/{contactId}/activity?workspaceId=&order=&cursor=`: the next page of the contact
 * page's activity timeline, responses and displays combined (ENG-7962). The page renders the first one.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZContactParams, query: ZContactActivityQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listContactActivityOperation({
      authentication,
      contactId: parsedInput.params.contactId,
      query: parsedInput.query,
      requestId,
      instance,
    }),
});
