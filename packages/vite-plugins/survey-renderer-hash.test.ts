import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { computeSurveyRendererHash } from "./survey-renderer-hash";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "survey-renderer-hash-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("computeSurveyRendererHash", () => {
  test("is the first 12 hex characters of the renderer's SHA-256", async () => {
    const rendererPath = join(workDir, "index.umd.cjs");
    await writeFile(rendererPath, "sdk core");

    // `printf 'sdk core' | shasum -a 256`
    expect(computeSurveyRendererHash({ rendererPath, packageName: "@formbricks/web-shell" })).toBe(
      "41646eaefb2c"
    );
  });

  test("fails without the renderer, naming the Turbo build that builds it first", () => {
    expect(() =>
      computeSurveyRendererHash({
        rendererPath: join(workDir, "missing.umd.cjs"),
        packageName: "@formbricks/web-shell",
      })
    ).toThrow("pnpm build --filter=@formbricks/web-shell");
  });
});
