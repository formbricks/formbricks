import { type Plugin, build } from "vite";
import { describe, expect, test } from "vitest";
import { forbidBundledPackagePlugin } from "./forbid-bundled-package";

const bundle = (sources: Record<string, string>) => {
  const virtualFiles: Plugin = {
    name: "virtual-fixture-files",
    enforce: "pre",
    resolveId: (source) => (source in sources ? source : null),
    load: (id) => sources[id] ?? null,
  };
  return build({
    configFile: false,
    logLevel: "silent",
    plugins: [virtualFiles, forbidBundledPackagePlugin("heavy", "Import the light module.")],
    build: {
      write: false,
      lib: { entry: "/src/entry.ts", formats: ["es"], fileName: "fixture" },
    },
  });
};

const HEAVY = "/repo/node_modules/heavy/index.js";

describe("forbidBundledPackagePlugin", () => {
  test("fails when the package is reached through another module, and names that module", async () => {
    const result = bundle({
      "/src/entry.ts": `export { label } from "/src/schema.ts";`,
      "/src/schema.ts": `import { parse } from "${HEAVY}"; export const label = parse("a");`,
      [HEAVY]: `export const parse = (value) => globalThis.heavy(value);`,
    });

    await expect(result).rejects.toThrow(
      /heavy is bundled into fixture\.\w+, through:\n\s+\/src\/schema\.ts\nImport the light module\./
    );
  });

  test("fails on a dynamic import, and names the module although the package is in another chunk", async () => {
    const result = bundle({
      "/src/entry.ts": `export const load = () => import("${HEAVY}");`,
      [HEAVY]: `export const parse = (value) => globalThis.heavy(value);`,
    });

    await expect(result).rejects.toThrow(/heavy is bundled into [^,]+, through:\n\s+\/src\/entry\.ts\n/);
  });

  test("passes when the import is only a type", async () => {
    const result = bundle({
      "/src/entry.ts": `import type { THeavy } from "${HEAVY}"; export const label = (value: THeavy) => value;`,
      [HEAVY]: `export const parse = (value) => globalThis.heavy(value);`,
    });

    await expect(result).resolves.toBeDefined();
  });

  test("passes when the imported value is tree-shaken away", async () => {
    const result = bundle({
      "/src/entry.ts": `export { label } from "/src/schema.ts";`,
      "/src/schema.ts": `import { parse } from "${HEAVY}"; export const label = "a"; export const unused = () => parse("a");`,
      [HEAVY]: `export const parse = (value) => globalThis.heavy(value);`,
    });

    await expect(result).resolves.toBeDefined();
  });

  test("passes for a package whose name only starts the same", async () => {
    const lookalike = "/repo/node_modules/heavy-duty/index.js";
    const result = bundle({
      "/src/entry.ts": `export { parse } from "${lookalike}";`,
      [lookalike]: `export const parse = (value) => globalThis.heavy(value);`,
    });

    await expect(result).resolves.toBeDefined();
  });
});
