/**
 * POST /api/internal/ai-translations?workspaceId= — translate the texts of a survey or a creative for
 * its editor's Language tab. Nothing is saved: the editor merges the result into its draft, so nothing is
 * audited. Session-only; the two editors are the only callers.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { translateFieldsOperation } from "./lib/operations";
import { ZAITranslationBody, ZAITranslationWorkspaceQuery } from "./schemas";

// @formbricks/ai pulls the provider SDKs, none of which are edge-compatible.
export const runtime = "nodejs";

export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZAITranslationWorkspaceQuery, body: ZAITranslationBody },
  // Its own budget: every call spends model tokens, unlike the default limit's ordinary reads and writes.
  customRateLimitConfig: rateLimitConfigs.api.internalAiTranslate,
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    translateFieldsOperation({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      body: parsedInput.body,
      requestId,
      instance,
    }),
});
