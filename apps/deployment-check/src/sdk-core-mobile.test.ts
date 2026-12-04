import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type TMobileManifest as TPublishedManifest,
  publishMobileFile,
} from "../../../packages/sdk-core/src/publish/publish-mobile-file.ts";
import { type TApiResponse } from "./api-client.ts";
import {
  type TMobileManifest,
  ZManifest,
  describeMobileFileProblem,
  readMobileManifest,
} from "./sdk-core-mobile.ts";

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

  test("reports a copy URL that does not parse instead of throwing", () => {
    const broken = { ...copy, url: "http://[" };

    expect(readMobileManifest(reply(200, { copies: [broken] }), MANIFEST_URL)).toEqual({
      problem: "names a file at an invalid URL (http://[)",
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

describe("the manifest SDK Core publishes", () => {
  // Compile-time half: the publisher's type and this schema's type are the same shape.
  type TSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
  const sameType: TSame<TPublishedManifest, TMobileManifest> = true;

  test("is what this check reads: it parses, with the same keys at every level", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "deployment-check-manifest-"));
    try {
      const builtFile = join(workDir, "mobile.umd.cjs");
      await writeFile(builtFile, "sdk core");
      await publishMobileFile({ builtFile, outputDir: join(workDir, "sdk"), version: "1.2.3", protocol: 1 });
      const published = JSON.parse(await readFile(join(workDir, "sdk", "mobile.json"), "utf8")) as {
        copies: Record<string, unknown>[];
      };

      expect(sameType).toBe(true);
      expect(ZManifest.safeParse(published).success).toBe(true);
      expect(Object.keys(published).sort()).toEqual(Object.keys(ZManifest.shape).sort());
      expect(Object.keys(published.copies[0]).sort()).toEqual(
        Object.keys(ZManifest.shape.copies.element.shape).sort()
      );
      expect(readMobileManifest(reply(200, published), MANIFEST_URL)).not.toHaveProperty("problem");
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
