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
  test("serves the built bytes under their content hash and drops every earlier copy", async () => {
    const builtFile = join(workDir, "index-popup.js");
    const outputDir = join(workDir, "public", "js", "sdk");
    await writeFile(builtFile, "drawing v2");
    await mkdir(outputDir, { recursive: true });
    for (const name of ["web-popup.js", "web-popup-0123456789ab.js", "web.umd.cjs", "web-debug.js"]) {
      await writeFile(join(outputDir, name), "old");
    }

    const fileName = await publishPopupDrawing({ builtFile, outputDir });

    expect(fileName).toBe(`web-popup-${hashPopupDrawing(Buffer.from("drawing v2"))}.js`);
    expect(fileName).toMatch(/^web-popup-[0-9a-f]{12}\.js$/);
    expect(await readFile(join(outputDir, fileName), "utf8")).toBe("drawing v2");
    expect((await readdir(outputDir)).sort()).toEqual([fileName, "web-debug.js", "web.umd.cjs"].sort());
  });
});
