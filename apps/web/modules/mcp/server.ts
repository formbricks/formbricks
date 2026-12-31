import "server-only";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { MCPAnalyticsOptions } from "@posthog/mcp";
import { createMcpHandler } from "mcp-handler";
import { logger } from "@formbricks/logger";
import { instrumentMcpServerWithTracing } from "@/lib/posthog/mcp-tracing";
import { loggableError } from "@/lib/utils/loggable-error";
import { getMcpAuthentication } from "./auth";
import { MCP_SERVER_INSTRUCTIONS, MCP_SERVER_NAME, MCP_SERVER_VERSION } from "./constants";
import { MCP_REQUEST_MAX_ELEMENTS } from "./request-budget";
import { mcpRequestStateCodec } from "./request-state";
import { registerAccessSettingsTools } from "./tools/access-settings";
import { registerAudienceTools } from "./tools/audience";
import { registerBrandKitTools } from "./tools/brand-kits";
import { registerContactAttributeKeyTools } from "./tools/contact-attribute-keys";
import { registerContactDirectoryTools } from "./tools/contact-directories";
import { registerContactTools } from "./tools/contacts";
import { registerCreativeTools } from "./tools/creatives";
import { registerDashboardTools } from "./tools/dashboards";
import { registerSurveyDistributionTools } from "./tools/distributions";
import { registerEmbeddedDataTools } from "./tools/embedded-data";
import { registerFeedbackRecordTools } from "./tools/feedback-records";
import { registerSurveyInviteTools } from "./tools/invites";
import { registerKnowledgeGraphTools } from "./tools/knowledge-graphs";
import { registerMemberAttributeTools } from "./tools/member-attributes";
import { registerSurveyPreviewLinkTools } from "./tools/preview-link";
import { registerResponseTools } from "./tools/responses";
import { registerSegmentTools } from "./tools/segments";
import { registerSurveyTools } from "./tools/surveys";
import { registerTagTools } from "./tools/tags";
import { registerTaxonomyTools } from "./tools/taxonomy";
import { registerWorkflowTools } from "./tools/workflows";
import { registerWorkspaceTools } from "./tools/workspaces";

/**
 * PostHog's MCP SDK awaits `identify()` before the real tool handler runs (it
 * resolves identity/metadata as part of building the analytics event, ahead of
 * `execute()` - see @posthog/mcp's `prepareToolCallEvent`). That puts this
 * function on the critical path of every single tool call, so it must stay
 * synchronous-cheap: no DB/network calls here, ever. This is also why OAuth
 * sessions get no organization group - OAuth tokens are user-scoped (a user can
 * belong to several organizations), so resolving one correctly would require a
 * lookup, which this path can't afford. API keys already carry organizationId
 * with no extra work, so they get grouped; OAuth calls don't.
 *
 * Never let identity resolution break a real tool call - analytics identity is
 * best-effort. Any failure here falls back to an anonymous event, not a thrown
 * error into the MCP request path.
 */
// `identify` is a union of callback | static identity | null — pick the callback member so
// callers (and tests) can invoke this directly.
type TMcpIdentifyFn = Extract<NonNullable<MCPAnalyticsOptions["identify"]>, CallableFunction>;

// oxlint-disable-next-line typescript/require-await -- @posthog/mcp types `identify` as returning a promise
export const identifyMcpUser: TMcpIdentifyFn = async (_request, extra) => {
  try {
    // Read BOTH locations, deliberately. @posthog/mcp hands us its own compat context, where SDK v2's
    // auth sits at `http.authInfo` while v1's sat flat on `extra.authInfo`. Reading only the flat one
    // (as this did before the v2 migration) yields undefined and degrades every MCP event to an
    // anonymous distinctId - and because identity here is best-effort by design, that failure is
    // completely silent. Keeping the v1 fallback costs nothing and covers a compat context built by an
    // older analytics SDK.
    const context = extra as { authInfo?: AuthInfo; http?: { authInfo?: AuthInfo } } | undefined;
    const authInfo = context?.http?.authInfo ?? context?.authInfo;
    const authentication = getMcpAuthentication(authInfo);

    if (!authentication) return null;

    if ("apiKeyId" in authentication) {
      return {
        distinctId: `apiKey:${authentication.apiKeyId}`,
        groups: { organization: authentication.organizationId },
      };
    }

    return { distinctId: authentication.user.id };
  } catch (error) {
    logger.warn({ err: loggableError(error) }, "Failed to identify MCP user for PostHog tracing");
    return null;
  }
};

/**
 * One options object in v2 (it was three arguments in v1). The v1 handler options are gone rather than
 * moved: `sessionIdGenerator` and `disableSse` because protocol 2026-07-28 removed sessions and the SSE
 * transport outright, and `basePath`/`maxDuration` because the handler now serves whatever route the
 * framework mounts it on - `app/api/mcp/route.ts` is that mount point.
 *
 * Exported so the choices below can be asserted directly. The alternative - reading
 * `createMcpHandler.mock.calls` - cannot work in this repo: `vitestSetup.ts` runs `vi.resetAllMocks()`
 * in a global `beforeEach`, which wipes the import-time call before any test body runs.
 */
export const MCP_HANDLER_OPTIONS = {
  serverInfo: {
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  },
  verboseLogs: false,
  // Shown to the model once per session. Tool results carry text that third parties wrote (an anonymous
  // respondent's answer, a feedback record, a contact attribute); this is the one place that tells the
  // agent so, ahead of any tool description. Deletes are also guarded server-side (`mayAssertConfirm`),
  // so this is the hint, not the control. docs/development/technical-handbook/ai-code.mdx.
  instructions: MCP_SERVER_INSTRUCTIONS,
  // GHSA-46jr-4wx8-v453: SDK 2.3 leaves its pre-validation limit disabled unless configured.
  // The route also checks the combined budget across calls in a legacy batch.
  maxToolInputElements: MCP_REQUEST_MAX_ELEMENTS,
  // Refuse `subscriptions/listen` outright. Protocol 2026-07-28 replaced the GET SSE endpoint and
  // `resources/subscribe` with a long-lived POST-response stream, which this POST route now serves -
  // under the v1 `disableSse: true` there was no long-lived path at all, so the migration would
  // otherwise open one. We register no resources and emit no list-changed notifications, so such a
  // stream can never deliver anything: a 2026-era client opens one on connect and then holds a
  // connection plus a keepalive timer for nothing. The SDK's default cap is 1024 *per process*, and
  // this handler is a module singleton, so any authenticated caller could hold that many.
  //
  // 0 disables rather than meaning "unlimited": the router gates on `open.size >= maxSubscriptions`
  // and the option is read with `??`, so 0 survives instead of falling back to the default. Verified
  // against the SDK - a listen request comes back `-32603 Subscription limit reached` on plain JSON
  // with the connection closed, instead of a held-open `text/event-stream`.
  //
  // Refusing it is safe for a real 2026-era client, which was the open question: Claude Code takes the
  // refusal, goes straight on to `tools/list`, retries the stream three times with exponential backoff
  // (1s/2s/4s), gives up, and calls tools normally. Not fatal, and not a hot loop. If a future client
  // does treat it as fatal, prefer `maxSubscriptions: 1` (accepted but capped) over reverting to the
  // default.
  //
  // Revisit when we actually have something to notify about (resources, or tools that change at
  // runtime); `mcp-handler` 2.1.1 is the version that forwards this option.
  maxSubscriptions: 0,
  /**
   * Integrity for the multi-round-trip `requestState` the delete tools mint.
   *
   * `requestState` round-trips through the client and comes back as attacker-controlled input, and
   * the SDK verifies nothing by default — leaving this unset would hand a handler whatever string
   * the client chose to echo. The hook runs before the handler on every round that carries state, so
   * a forged or expired one is refused at the seam and never reaches a tool.
   *
   * Server-level rather than per-tool because that is where the SDK puts it: one verifier covers
   * every tool that ever mints state, which is also what stops a future tool from forgetting.
   */
  // eslint-disable-next-line typescript/unbound-method -- the SDK codec's methods are closures, and server.test.ts pins this to be the codec's own verifier
  requestState: { verify: mcpRequestStateCodec.verify },
} as const;

export const mcpHandler = createMcpHandler((server) => {
  registerSurveyTools(server);
  registerWorkflowTools(server);
  registerWorkspaceTools(server);
  registerBrandKitTools(server);
  registerFeedbackRecordTools(server);
  registerResponseTools(server);
  registerSurveyInviteTools(server);
  registerSurveyDistributionTools(server);
  registerSurveyPreviewLinkTools(server);
  registerEmbeddedDataTools(server);
  registerTagTools(server);
  registerKnowledgeGraphTools(server);
  registerTaxonomyTools(server);
  registerCreativeTools(server);
  registerDashboardTools(server);
  registerAudienceTools(server);
  registerContactTools(server);
  registerContactAttributeKeyTools(server);
  registerSegmentTools(server);
  registerMemberAttributeTools(server);
  registerContactDirectoryTools(server);
  registerAccessSettingsTools(server);
  instrumentMcpServerWithTracing(server, identifyMcpUser);
}, MCP_HANDLER_OPTIONS);
