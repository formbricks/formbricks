import { describe, expect, test } from "vitest";
import { isSharedGrantReconnect } from "./shared-grant";

const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";

describe("isSharedGrantReconnect", () => {
  test("is true for a metadata-document client that already has a grant", () => {
    expect(isSharedGrantReconnect(CLAUDE, true)).toBe(true);
  });

  test("is false for the first connection of a metadata-document client", () => {
    expect(isSharedGrantReconnect(CLAUDE, false)).toBe(false);
  });

  test("is false for a self-registered client, whose client_id is its own", () => {
    expect(isSharedGrantReconnect("e1b2c3d4-registered-client", true)).toBe(false);
  });
});
