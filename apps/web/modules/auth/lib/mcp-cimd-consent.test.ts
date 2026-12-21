import { describe, expect, test, vi } from "vitest";
import { requireConsentForSharedClientId } from "./mcp-cimd-options";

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
