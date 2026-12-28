import { vi } from "vitest";

// Env-dependent URL getters pinned; scope constants stay real — the whole point of this suite
// is to exercise the actual advertised-scope → DCR → authorize chain (ENG-1055).
// The grant claim reads PostgreSQL, which this in-memory provider has none of; mcp-grant-token-claim.test.ts
// covers it.
vi.mock("../mcp-grant-token-claim", () => ({ mcpGrantAccessTokenClaims: vi.fn(() => Promise.resolve({})) }));
vi.mock("@/lib/env", () => ({
  env: {
    WEBAPP_URL: "http://localhost:3000",
    BETTER_AUTH_URL: undefined,
    NEXTAUTH_URL: undefined,
    PUBLIC_URL: undefined,
    MCP_DCR_ALLOWED_REDIRECT_URIS: undefined,
  },
}));
