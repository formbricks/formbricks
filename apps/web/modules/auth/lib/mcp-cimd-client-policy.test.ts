import { describe, expect, test, vi } from "vitest";
import {
  HOSTED_MCP_CLIENT_ID_DOCUMENTS,
  getAllowedCimdClientIds,
  isCimdClientIdAllowed,
} from "./mcp-cimd-client-policy";

vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: { MCP_CIMD_ALLOWED_CLIENT_IDS: ["https://client.example.com/oauth/client-metadata.json"] },
}));

describe("CIMD client policy", () => {
  test("trusts exactly the four vendor documents plus the operator's entries", () => {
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
    "https://cursor.com/oauth/mcp-client.json",
    "https://grok.com/oauth/mcp-client.json",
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
