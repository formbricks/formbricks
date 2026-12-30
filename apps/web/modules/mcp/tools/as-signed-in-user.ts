import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";

/**
 * Runs an operation whose HTTP route is session-only, for a tool that offers it over OAuth. An OAuth
 * connection acts as its user; an API key gets a 403 with `refusal`, as it would over HTTP, so MCP never
 * widens what a key can do.
 */
export const asSignedInUser = (
  { authentication, requestId }: { authentication: TV3Authentication; requestId: string },
  refusal: string,
  operation: () => Promise<Response>
): Promise<Response> =>
  authentication && "apiKeyId" in authentication
    ? Promise.resolve(problemForbidden(requestId, refusal, MCP_API_ROUTE))
    : operation();
