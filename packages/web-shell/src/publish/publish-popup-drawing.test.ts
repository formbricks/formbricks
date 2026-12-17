// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPopupDrawing, publishPopupDrawing } from "./publish-popup-drawing";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "popup-drawing-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("publishPopupDrawing", () => {
  test("serves the built bytes under the one fixed name, drops hashed copies and returns the hash", async () => {
    const builtFile = join(workDir, "index-popup.js");
    const outputDir = join(workDir, "public", "js", "sdk");
    await writeFile(builtFile, "drawing v2");
    await mkdir(outputDir, { recursive: true });
    for (const name of ["web-popup.js", "web-popup-0123456789ab.js", "web.umd.cjs", "web-debug.js"]) {
      await writeFile(join(outputDir, name), "old");
    }

    const hash = await publishPopupDrawing({ builtFile, outputDir });

    expect(hash).toBe(hashPopupDrawing(Buffer.from("drawing v2")));
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(await readFile(join(outputDir, "web-popup.js"), "utf8")).toBe("drawing v2");
    expect((await readdir(outputDir)).sort()).toEqual(["web-debug.js", "web-popup.js", "web.umd.cjs"]);
  });
});
