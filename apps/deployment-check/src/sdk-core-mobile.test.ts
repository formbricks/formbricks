import { describe, expect, test } from "vitest";
import { type TApiResponse } from "./api-client.ts";
import { describeMobileFileProblem, readMobileManifest } from "./sdk-core-mobile.ts";

const MANIFEST_URL = "https://surveys.example.com/base/js/sdk/mobile.json";
// `printf 'sdk core' | shasum -a 256`
const SHA256 = "41646eaefb2cdf33312d1d4f734bb69e506cf3f8f0aa5cc1aab54cad48a5bd8b";

const reply = (status: number, json: unknown, text = JSON.stringify(json)): TApiResponse => ({
  status,
  ok: status >= 200 && status < 300,
  text,
  json,
});

const copy = { protocol: 1, version: "1.0.0", sha256: SHA256, url: "mobile.umd.cjs?v=41646eaefb2c" };

describe("readMobileManifest", () => {
  test("resolves each copy's URL against the manifest's, under a base path", () => {
    expect(readMobileManifest(reply(200, { copies: [copy] }), MANIFEST_URL)).toEqual({
      copies: [{ ...copy, url: "https://surveys.example.com/base/js/sdk/mobile.umd.cjs?v=41646eaefb2c" }],
    });
  });

  test("reports a server from before 6.3, which has no manifest", () => {
    expect(readMobileManifest(reply(404, undefined, "Not found"), MANIFEST_URL)).toEqual({
      problem: "returned HTTP 404",
    });
  });

  test("reports an HTML page or a body that is not a manifest", () => {
    expect(readMobileManifest(reply(200, undefined, "<!DOCTYPE html>"), MANIFEST_URL)).toEqual({
      problem: "returned something that is not the SDK Core manifest",
    });
    expect(readMobileManifest(reply(200, { copies: [] }), MANIFEST_URL)).toEqual({
      problem: "returned something that is not the SDK Core manifest",
    });
    expect(
      readMobileManifest(reply(200, { copies: [{ ...copy, sha256: "not-a-hash" }] }), MANIFEST_URL)
    ).toEqual({ problem: "returned something that is not the SDK Core manifest" });
  });

  test("reports a copy on another origin, which mobile shells refuse", () => {
    const elsewhere = { ...copy, url: "https://cdn.example.net/mobile.umd.cjs" };

    expect(readMobileManifest(reply(200, { copies: [elsewhere] }), MANIFEST_URL)).toEqual({
      problem: "names a file on another origin (https://cdn.example.net)",
    });
  });
});

describe("describeMobileFileProblem", () => {
  test("accepts the bytes the manifest's SHA-256 names", () => {
    expect(
      describeMobileFileProblem({ status: 200, bytes: Buffer.from("sdk core") }, SHA256)
    ).toBeUndefined();
  });

  test("reports other bytes with both hashes", () => {
    expect(describeMobileFileProblem({ status: 200, bytes: Buffer.from("sdk cor") }, SHA256)).toBe(
      // `printf 'sdk cor' | shasum -a 256`
      `has SHA-256 aaf31fab6442810c5e00df2b0f68a4f7b5208b997323a447e039767081952a4c, but the manifest names ${SHA256}`
    );
  });

  test("reports a non-200 status", () => {
    expect(describeMobileFileProblem({ status: 404, bytes: Buffer.from("") }, SHA256)).toBe(
      "returned HTTP 404"
    );
  });
});
