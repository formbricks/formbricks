import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { compareSpecs } from "./check-spec.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(scriptDir, "check-spec.mjs");

const runCheck = (committed: string, generated: string) => {
  const dir = mkdtempSync(join(tmpdir(), "openapi-check-"));
  try {
    const committedPath = join(dir, "committed.yml");
    const generatedPath = join(dir, "generated.yml");
    writeFileSync(committedPath, committed);
    writeFileSync(generatedPath, generated);
    return spawnSync(process.execPath, [scriptPath, committedPath, generatedPath], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("v2 OpenAPI spec checker", () => {
  test("accepts identical committed and generated specs", () => {
    const spec = "openapi: 3.1.0\npaths: {}\n";

    expect(compareSpecs(spec, spec)).toEqual({ upToDate: true });

    const result = runCheck(spec, spec);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is in sync");
  });

  test("rejects a stale committed spec and reports the first differing line", () => {
    const committed = "openapi: 3.1.0\ninfo:\n  version: 1.0.0\n";
    const generated = "openapi: 3.1.0\ninfo:\n  version: 2.0.0\n";

    expect(compareSpecs(committed, generated)).toEqual({ upToDate: false, firstDifferenceLine: 3 });

    const result = runCheck(committed, generated);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is out of sync");
    expect(result.stderr).toContain("first difference at line 3");
    expect(result.stderr).toContain("pnpm generate-api-specs");
  });

  test("reports a missing committed spec as stale", () => {
    const dir = mkdtempSync(join(tmpdir(), "openapi-check-"));
    try {
      const generatedPath = join(dir, "generated.yml");
      writeFileSync(generatedPath, "openapi: 3.1.0\n");
      const result = spawnSync(process.execPath, [scriptPath, join(dir, "missing.yml"), generatedPath], {
        encoding: "utf8",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("first difference at line 1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runs when invoked through a symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "openapi-check-"));
    try {
      const linkPath = join(dir, "check-spec.mjs");
      symlinkSync(scriptPath, linkPath);
      const committedPath = join(dir, "committed.yml");
      const generatedPath = join(dir, "generated.yml");
      writeFileSync(committedPath, "openapi: 3.1.0\n");
      writeFileSync(generatedPath, "openapi: 3.1.0\nchanged: true\n");
      const result = spawnSync(process.execPath, [linkPath, committedPath, generatedPath], {
        encoding: "utf8",
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("is out of sync");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("lint runs the v2 spec check in check mode", () => {
    const rootPackage = JSON.parse(readFileSync(resolve(scriptDir, "../../../../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const webPackage = JSON.parse(readFileSync(resolve(scriptDir, "../../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(rootPackage.scripts.lint).toContain("pnpm api:v2:check");
    expect(rootPackage.scripts["api:v2:check"]).toBe("./apps/web/scripts/openapi/generate.sh --check");
    expect(webPackage.scripts["generate-api-specs"]).toBe("./scripts/openapi/generate.sh");
  });
});
