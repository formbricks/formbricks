import { describe, expect, test, vi } from "vitest";
import { checkSharedClientAuthorization, requireConsentForSharedClientId } from "./mcp-cimd-options";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: { MCP_CIMD_ALLOWED_CLIENT_IDS: undefined, MCP_CIMD_ENABLED: undefined },
}));

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";

/** The `/authorize` rewrite that keeps an existing grant from skipping consent for a shared client_id. */
describe("requireConsentForSharedClientId", () => {
  test("adds consent for a listed document client_id", () => {
    expect(requireConsentForSharedClientId({ client_id: CLAUDE, state: "s" })).toEqual({
      client_id: CLAUDE,
      state: "s",
      prompt: "consent",
    });
  });

  test("keeps the other prompts, so prompt=none becomes an invalid prompt that gets no code", () => {
    expect(requireConsentForSharedClientId({ client_id: CLAUDE, prompt: "none" })?.prompt).toBe(
      "none consent"
    );
    expect(requireConsentForSharedClientId({ client_id: CLAUDE, prompt: "login" })?.prompt).toBe(
      "login consent"
    );
  });

  test("changes nothing when consent is already asked for", () => {
    expect(requireConsentForSharedClientId({ client_id: CLAUDE, prompt: "login consent" })).toBeNull();
  });

  test.each([
    ["a DCR client_id", { client_id: "hPNCIefioZAYwVUSNOsBcETrabhJcugN" }],
    ["an unlisted URL", { client_id: "https://evil.example/client.json" }],
    ["no client_id", { state: "s" }],
    ["a non-string client_id", { client_id: ["a", "b"] }],
    ["no query", undefined],
  ])("changes nothing for %s", (_name, query) => {
    expect(requireConsentForSharedClientId(query)).toBeNull();
  });
});

describe("checkSharedClientAuthorization", () => {
  test("refuses a listed client's redirect that is not on its origin or reviewed list", () => {
    expect(
      checkSharedClientAuthorization({ client_id: CLAUDE, redirect_uri: "https://evil.example.com/cb" })
    ).toEqual({ kind: "refuse", clientId: CLAUDE, redirectUri: "https://evil.example.com/cb" });
    expect(checkSharedClientAuthorization({ client_id: CLAUDE })).toEqual({
      kind: "refuse",
      clientId: CLAUDE,
      redirectUri: "",
    });
  });

  test("adds consent for an allowed redirect", () => {
    expect(
      checkSharedClientAuthorization({
        client_id: CLAUDE,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      })
    ).toEqual({
      kind: "rewrite",
      params: {
        client_id: CLAUDE,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        prompt: "consent",
      },
    });
  });

  test.each([
    ["no parameters", undefined],
    ["an array", [CLAUDE]],
    [
      "a DCR client",
      { client_id: "hPNCIefioZAYwVUSNOsBcETrabhJcugN", redirect_uri: "https://evil.example.com/cb" },
    ],
    [
      "consent already asked for",
      { client_id: CLAUDE, redirect_uri: "https://claude.ai/api/mcp/auth_callback", prompt: "consent" },
    ],
  ])("changes nothing for %s", (_name, params) => {
    expect(checkSharedClientAuthorization(params)).toBeNull();
  });
});
