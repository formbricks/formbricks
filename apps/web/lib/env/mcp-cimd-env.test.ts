import { describe, expect, test } from "vitest";
import { ZCimdClientIdList } from "./mcp";
import { SERVER_ENV_SCHEMA } from "./server-schema";

describe("MCP_CIMD_ALLOWED_CLIENT_IDS", () => {
  test("is validated by ZCimdClientIdList", () => {
    expect(SERVER_ENV_SCHEMA.MCP_CIMD_ALLOWED_CLIENT_IDS).toBe(ZCimdClientIdList);
  });

  test.each([undefined, "", "  ", " , "])("treats %j as unset", (value) => {
    expect(ZCimdClientIdList.parse(value)).toBeUndefined();
  });

  test("parses a trimmed comma-separated list", () => {
    expect(
      ZCimdClientIdList.parse(
        " https://client.example.com/oauth/client.json ,https://other.example.org/clients/app,"
      )
    ).toEqual(["https://client.example.com/oauth/client.json", "https://other.example.org/clients/app"]);
  });

  test.each([
    "http://client.example.com/client.json",
    "https://*.example.com/client.json",
    "https://client.example.com/*",
    "https://client.example.com/client.json#frag",
    "https://client.example.com/client.json#",
    "https://client.example.com",
    "https://client.example.com/",
    "https://CLIENT.example.com/client.json",
    "https://client.example.com:443/client.json",
    "https://client.example.com/a/../client.json",
    "https://localhost:8443/client.json",
    "https://127.0.0.1/client.json",
    "https://[::1]/client.json",
    "https://app.localhost/client.json",
    "https://user:pass@client.example.com/client.json",
    "com.example.app:/callback",
    "not a url",
    "https://client.example.com/ok,http://evil.example.com/client.json",
  ])("rejects the unsafe value %s", (value) => {
    expect(ZCimdClientIdList.safeParse(value).success).toBe(false);
  });
});

describe("MCP_CIMD_DISABLED", () => {
  const schema = SERVER_ENV_SCHEMA.MCP_CIMD_DISABLED;

  test.each([
    [undefined, undefined],
    ["", undefined],
    ["  ", undefined],
    ["1", "1"],
    ["0", "0"],
  ])("parses %j as %j", (value, expected) => {
    expect(schema.parse(value)).toBe(expected);
  });

  test.each(["true", "yes", "2"])("rejects %j", (value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});
