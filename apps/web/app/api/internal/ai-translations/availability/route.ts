import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getAITranslationAvailabilityOperation } from "../lib/operations";
import { ZAITranslationWorkspaceQuery } from "../schemas";

/** `GET /api/internal/ai-translations/availability?workspaceId=`: whether an editor may offer AI translation. */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZAITranslationWorkspaceQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getAITranslationAvailabilityOperation({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      requestId,
      instance,
    }),
});
