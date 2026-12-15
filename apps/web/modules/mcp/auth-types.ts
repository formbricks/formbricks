import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { type TMcpGrant } from "./grant";

export type TMcpAuthInfo = AuthInfo & {
  extra: {
    formbricksAuthentication: TV3Authentication;
    requestId: string;
    authMethod: "apiKey" | "oauth";
    /**
     * Set on an OAuth token whose user holds only the Dashboard viewer role (ADR-0025). Such a token is
     * trimmed to `dashboards:read`, and the dashboard-bound chart read accepts it on that scope alone.
     */
    dashboardViewerOnly?: boolean;
    /**
     * The connection's grant (ADR-0041), read with the user on every OAuth request. Every tool call is
     * held to its permissions on top of the token's scopes, and every authorization decision to its
     * organization & workspace access (ADR-0042). Absent on the API-key path, which has no grant.
     */
    grant?: TMcpRequestGrant;
  };
};

/** A request's grant: what the tool guard reads, and its id, the subject `can()` checks it as. */
export type TMcpRequestGrant = TMcpGrant & { id: string };

export type TMcpAuthenticationResult =
  | {
      ok: true;
      authInfo: TMcpAuthInfo;
      requestId: string;
    }
  | {
      ok: false;
      response: Response;
      requestId: string;
    };

/**
 * The slice of the SDK's `ServerContext` our tools actually read. Derived from it rather than
 * hand-written, so it tracks the SDK, but narrow enough that a test can hand a handler
 * `{ http: { authInfo } }` instead of constructing a whole context.
 *
 * `http` is optional because it is absent on non-HTTP transports. Ours is HTTP-only, so in practice it
 * is always there — but the tools already handle a missing token, so nothing needs to assert it.
 */
/**
 * `mcpReq` joins `http` here for the multi-round-trip tools: a confirmation arrives as
 * `mcpReq.inputResponses` and its sealed state as `mcpReq.requestState()`, neither of which is
 * reachable through `http`. Still a `Pick` rather than the whole `ServerContext`, so a tool cannot
 * quietly start driving the server from inside a handler.
 */
export type TMcpToolContext = Pick<ServerContext, "http" | "mcpReq">;
