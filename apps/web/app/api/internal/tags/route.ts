import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { listTagsOperation } from "./lib/manage-tags";
import { createTagOperation } from "./lib/operations";
import { ZCreateTagBody, ZTagListQuery } from "./schemas";

/**
 * `GET /api/internal/tags`: list a workspace's tags with their response counts, for the tags settings page.
 *
 * Session-only, deliberately, like every tag route: these replace `authenticatedActionClient` server actions
 * that only ever ran for a signed-in user, so accepting `x-api-key` would widen the surface rather than
 * migrate it. That is why they live under `/api/internal` and not in the public v3 reference (ENG-2533).
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZTagListQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listTagsOperation({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      requestId,
      instance,
    }),
});

/** `POST /api/internal/tags`: create a tag in the workspace the body names, from the response card's tag picker. */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body: ZCreateTagBody },
  action: "created",
  targetType: "tag",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    createTagOperation({ authentication, body: parsedInput.body, requestId, instance, auditLog }),
});
