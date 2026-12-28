import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { describe, expect, test } from "vitest";

/**
 * The production transport against hosts it must never connect to. Every case is refused before a socket
 * opens (IP literals are classified, `localhost` resolves to loopback), so this needs no network and
 * shows the SSRF guard is wired into what `auth.ts` actually uses, even for an allowlisted entry.
 */
describe("the production CIMD transport refuses non-public targets", () => {
  test.each([
    "https://127.0.0.1/client.json",
    "https://[::1]/client.json",
    "https://[::ffff:127.0.0.1]/client.json",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/client.json",
    "https://172.16.0.1/client.json",
    "https://192.168.1.1/client.json",
    "https://100.64.0.1/client.json",
    "https://0.0.0.0/client.json",
    "https://localhost/client.json",
    "http://example.com/client.json",
  ])("%s", async (url) => {
    await expect(fetchClientMetadataResource(url, { redirect: "manual" })).rejects.toBeDefined();
  });
});
