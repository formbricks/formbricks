import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import { resolveConfig } from "vite";
import { PACKAGE_ROOT } from "./build";

describe("type declarations of the web build", () => {
  const generatesDeclarations = async (write: boolean): Promise<boolean> => {
    const config = await resolveConfig(
      {
        configFile: resolve(PACKAGE_ROOT, "vite.config.ts"),
        root: PACKAGE_ROOT,
        mode: "web",
        logLevel: "silent",
        build: { write },
      },
      "build"
    );
    return config.plugins.some((plugin) => plugin.name === "vite:dts");
  };

  // They need a full TypeScript program, which took the boundary tests' in-memory builds to the edge of
  // their 60 s limit on CI, only to be thrown away.
  test("are generated when the build writes dist/, and skipped when it stays in memory", async () => {
    expect(await generatesDeclarations(true)).toBe(true);
    expect(await generatesDeclarations(false)).toBe(false);
  }, 60_000);
});
