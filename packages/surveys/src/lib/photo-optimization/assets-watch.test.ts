import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { expect, test, vi } from "vitest";
import { getPhotoAssets, heicDecoderFile } from "../../../photo-assets.vite";

test("watch rebuilds worker dependencies and updates the renderer's content-hashed URL", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "formbricks-photo-watch-"));
  const root = join(temporary, "packages/surveys");
  const workerDirectory = join(root, "src/lib/photo-optimization");
  await mkdir(workerDirectory, { recursive: true });
  const profile = join(workerDirectory, "profile.ts");
  await writeFile(profile, 'export const marker = "before";');
  await writeFile(
    join(workerDirectory, "worker.ts"),
    'import { marker } from "./profile"; globalThis.photoMarker = marker;'
  );
  const entry = join(root, "entry.ts");
  const client = fileURLToPath(new URL("./client.ts", import.meta.url));
  await writeFile(entry, `export { preparePhoto, setPhotoAssetBaseUrl } from ${JSON.stringify(client)};`);
  const assets = await getPhotoAssets(root);
  const watcher = await build({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [assets.plugin],
    define: {
      __FB_HEIC_DECODER_FILE__: JSON.stringify(heicDecoderFile),
    },
    build: {
      watch: {},
      emptyOutDir: false,
      lib: { entry, formats: ["es"], fileName: () => "renderer.js" },
    },
  });
  if (Array.isArray(watcher) || !("on" in watcher)) throw new Error("Expected a watch build");
  let builds = 0;
  let error: unknown;
  watcher.on("event", (event) => {
    if (event.code === "END") builds++;
    if (event.code === "ERROR") error = event.error;
  });
  try {
    await vi.waitFor(
      () => {
        expect(error).toBeUndefined();
        expect(builds).toBeGreaterThan(0);
      },
      { timeout: 10_000 }
    );
    const before = assets.workerFile;
    await writeFile(profile, 'export const marker = "after";');
    await vi.waitFor(
      () => {
        expect(error).toBeUndefined();
        expect(builds).toBeGreaterThan(1);
      },
      { timeout: 10_000 }
    );
    expect(assets.workerFile).not.toBe(before);
    expect(await readFile(join(root, "dist", assets.workerFile), "utf8")).toContain("after");
    expect(await readFile(join(root, "dist/renderer.js"), "utf8")).toContain(assets.workerFile);
  } finally {
    await watcher.close();
    await rm(temporary, { recursive: true, force: true });
  }
}, 30_000);
