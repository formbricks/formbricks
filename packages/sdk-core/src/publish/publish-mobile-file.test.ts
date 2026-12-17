import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfigFromFile } from "vite";
import { PACKAGE_ROOT } from "@/tests/build";
import { publishMobileFile } from "./publish-mobile-file";

// What mobile shells trust (spec section 5, ADR 0071): the manifest at /js/sdk/mobile.json names the
// mobile file by its SHA-256, and the file it points to must be exactly those bytes.

// A known input and its SHA-256, worked out independently (`printf 'sdk core' | shasum -a 256`).
const BUILT = "sdk core";
const BUILT_SHA256 = "41646eaefb2cdf33312d1d4f734bb69e506cf3f8f0aa5cc1aab54cad48a5bd8b";

let workDir: string;
let builtFile: string;
let outputDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "sdk-core-publish-"));
  builtFile = join(workDir, "dist", "mobile.umd.cjs");
  outputDir = join(workDir, "public", "js", "sdk");
  await mkdir(join(workDir, "dist"), { recursive: true });
  await writeFile(builtFile, BUILT);
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const readManifest = async () =>
  JSON.parse(await readFile(join(outputDir, "mobile.json"), "utf8")) as unknown;

describe("publishMobileFile", () => {
  test("serves the built file under a name that holds its hash, and a manifest naming it by its SHA-256", async () => {
    await publishMobileFile({ builtFile, outputDir, version: "1.2.3", protocol: 1 });

    const fileName = `mobile-${BUILT_SHA256.slice(0, 12)}.umd.cjs`;
    expect(await readFile(join(outputDir, fileName), "utf8")).toBe(BUILT);
    expect(await readManifest()).toEqual({
      copies: [
        {
          protocol: 1,
          version: "1.2.3",
          sha256: BUILT_SHA256,
          // Relative to the manifest, so it works under any host and BASE_PATH and never names another origin.
          url: fileName,
        },
      ],
    });
  });

  test("a rebuilt file gets a new file name, so a server or CDN that still has the old bytes can't answer it", async () => {
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, "mobile.umd.cjs"), "a copy from before hashed names");
    await publishMobileFile({ builtFile, outputDir, version: "1.2.3", protocol: 1 });
    const before = (await readManifest()) as { copies: { url: string }[] };

    await writeFile(builtFile, "sdk core, fixed");
    await publishMobileFile({ builtFile, outputDir, version: "1.2.4", protocol: 1 });
    const after = (await readManifest()) as { copies: { sha256: string; url: string }[] };

    expect(after.copies[0].url).not.toBe(before.copies[0].url);
    expect(after.copies[0].sha256).not.toBe(BUILT_SHA256);
    expect(await readFile(join(outputDir, after.copies[0].url), "utf8")).toBe("sdk core, fixed");
    // Only the copy the manifest names stays.
    expect((await readdir(outputDir)).sort()).toEqual([after.copies[0].url, "mobile.json"]);
  });

  test("fails the build when there is no built file, rather than publishing a manifest for nothing", async () => {
    await rm(builtFile);

    await expect(publishMobileFile({ builtFile, outputDir, version: "1.2.3", protocol: 1 })).rejects.toThrow(
      /ENOENT/
    );
    await expect(readFile(join(outputDir, "mobile.json"))).rejects.toThrow(/ENOENT/);
  });
});

describe("which build publishes", () => {
  const pluginNames = async (mode: string): Promise<string[]> => {
    const loaded = await loadConfigFromFile(
      { command: "build", mode },
      resolve(PACKAGE_ROOT, "vite.config.ts"),
      PACKAGE_ROOT,
      "silent"
    );
    return (loaded?.config.plugins ?? [])
      .flat()
      .flatMap((plugin) => (plugin && typeof plugin === "object" && "name" in plugin ? [plugin.name] : []));
  };

  // Each config load bundles vite.config.ts, about 2 s apiece on CI with coverage on: three of them
  // ran past the default 5 s there.
  test("only the mobile build publishes the mobile file; the conformance and web builds never do", async () => {
    expect(await pluginNames("mobile")).toContain("sdk-core-publish-mobile-file");
    expect(await pluginNames("conformance")).not.toContain("sdk-core-publish-mobile-file");
    expect(await pluginNames("web")).not.toContain("sdk-core-publish-mobile-file");
  }, 60_000);
});
