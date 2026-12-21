import { describe, expect, test, vi } from "vitest";
import {
  HOSTED_MCP_CLIENT_ID_DOCUMENTS,
  getAllowedCimdClientIds,
  isCimdClientIdAllowed,
  isCimdRedirectUriAllowed,
} from "./mcp-cimd-client-policy";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: { MCP_CIMD_ALLOWED_CLIENT_IDS: ["https://client.example.com/oauth/client-metadata.json"] },
}));

describe("CIMD client policy", () => {
  test("trusts exactly the six vendor documents plus the operator's entries", () => {
    expect([...getAllowedCimdClientIds()].sort()).toEqual(
      [...HOSTED_MCP_CLIENT_ID_DOCUMENTS, "https://client.example.com/oauth/client-metadata.json"].sort()
    );
  });

  test.each(HOSTED_MCP_CLIENT_ID_DOCUMENTS)("allows built-in %s", (clientId) => {
    expect(isCimdClientIdAllowed(clientId)).toBe(true);
  });

  test.each([
    "https://client.example.com/oauth/client-metadata.json?x=1",
    "https://client.example.com/oauth/client-metadata.json/",
    "https://client.example.com/other.json",
    "https://claude.ai/",
    "https://claude.com/oauth/mcp-oauth-client-metadata",
    "https://cursor.com/oauth/mcp-client.json/",
    "https://www.cursor.com/oauth/mcp-client.json",
    "http://claude.ai/oauth/mcp-oauth-client-metadata",
    "",
  ])("refuses %j", (clientId) => {
    expect(isCimdClientIdAllowed(clientId)).toBe(false);
  });

  test("every built-in entry is a canonical https URL with a path", () => {
    for (const entry of HOSTED_MCP_CLIENT_ID_DOCUMENTS) {
      const url = new URL(entry);
      expect(url.protocol).toBe("https:");
      expect(url.href).toBe(entry);
      expect(url.pathname).not.toBe("/");
    }
  });
});

describe("isCimdRedirectUriAllowed", () => {
  const CURSOR = "https://cursor.com/oauth/mcp-client.json";
  const GROK = "https://grok.com/oauth/mcp-client.json";
  const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";

  test.each([
    [CLAUDE, "https://claude.ai/api/mcp/auth_callback"],
    [CLAUDE, "http://localhost:1234/cb"],
    [CLAUDE, "http://127.0.0.1/cb"],
    [CLAUDE, "https://[::1]:8443/cb"],
    [CLAUDE, "com.example.app:/cb"],
    [CURSOR, "https://www.cursor.com/agents/mcp/oauth/callback"],
    [CURSOR, "https://www.cursor.com/bot/mcp/oauth/callback"],
    [GROK, "https://grok.com/connectors-oauth-exchange-code/"],
    [GROK, "https://console.x.ai/connectors-oauth-exchange-code/"],
  ])("allows %s to send its code to %s", (clientId, redirectUri) => {
    expect(isCimdRedirectUriAllowed(clientId, redirectUri)).toBe(true);
  });

  test.each([
    [CLAUDE, "https://evil.example.com/cb"],
    [CLAUDE, "https://auth.claude.ai/cb"],
    [CLAUDE, "http://claude.ai/api/mcp/auth_callback"],
    [CLAUDE, "https://grok.com/connectors-oauth-exchange-code/"],
    [CURSOR, "https://console.x.ai/connectors-oauth-exchange-code/"],
    [CURSOR, "https://grok.com/connectors-oauth-exchange-code/"],
    [CURSOR, "https://www.cursor.com/agents/mcp/oauth/callback/"],
    [CURSOR, "https://www.cursor.com/agents/mcp/oauth/callback?next=https://evil.example.com"],
    [CURSOR, "http://www.cursor.com/agents/mcp/oauth/callback"],
    [GROK, "https://console.x.ai/other"],
    ["__proto__", "https://evil.example.com/cb"],
    [CLAUDE, ""],
    [CLAUDE, "not a url"],
  ])("refuses %s sending its code to %j", (clientId, redirectUri) => {
    expect(isCimdRedirectUriAllowed(clientId, redirectUri)).toBe(false);
  });
});
