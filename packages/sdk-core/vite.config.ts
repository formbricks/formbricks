/// <reference types="vitest" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import dts from "vite-plugin-dts";
import { defineConfig } from "vitest/config";
import type { ViteUserConfig } from "vitest/config";
import { rewriteNodeNextDtsSpecifiers } from "../vite-plugins/node-next-dts";
import { UMD_WITHOUT_AMD_OUTPUT } from "../vite-plugins/umd-without-amd";
import { PROTOCOL } from "./src/bridge/types";
import { publishMobileFilePlugin } from "./src/publish/publish-mobile-file";

type VitestPluginOption = NonNullable<ViteUserConfig["plugins"]>[number];

/**
 * One code base, two builds, picked by the mode (`vite build --mode mobile|web`; `build` runs both):
 *
 * - `mobile` → `dist/mobile.umd.cjs`, the file mobile shells download and bundle. It may assume only the
 *   runtime baseline (`src/mobile.boundary.test.ts` runs it in a bare `vm` context), so its entry never
 *   reaches `src/web/`. The build also publishes it to `apps/web/public/js/sdk/` as
 *   `mobile-<sha12>.umd.cjs`, with the manifest that names it (`mobile.json`), which the server serves
 *   (ADR 0071).
 * - `web` → `dist/web.js`, an ES module the web shell bundles into `/js/sdk/web.umd.cjs`.
 * - `conformance` → `dist/conformance.umd.cjs`, the fake SDK Core each shell's tests run in place of the
 *   mobile file (`src/conformance/README.md`). Same global and baseline as the mobile file.
 */
const packageJson = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};

const mobileBuild = {
  emptyOutDir: false,
  // The engines: JavaScriptCore on iOS, a hidden WebView on Android and Flutter, a 0×0 WebView on React
  // Native. ES2020 keeps the file parseable by the oldest of them the SDKs support.
  target: "es2020",
  rollupOptions: {
    output: { inlineDynamicImports: true, ...UMD_WITHOUT_AMD_OUTPUT },
  },
  lib: {
    entry: resolve(__dirname, "src/mobile.ts"),
    name: "formbricksSdkCore",
    formats: ["umd" as const],
    fileName: () => "mobile.umd.cjs",
  },
};

const conformanceBuild = {
  ...mobileBuild,
  lib: {
    ...mobileBuild.lib,
    entry: resolve(__dirname, "src/conformance.ts"),
    fileName: () => "conformance.umd.cjs",
  },
};

const webBuild = {
  emptyOutDir: false,
  lib: {
    entry: resolve(__dirname, "src/web.ts"),
    formats: ["es" as const],
    fileName: () => "web.js",
  },
};

export default defineConfig(({ mode }) => {
  const target = mode === "web" || mode === "conformance" ? mode : "mobile";
  const builds = { mobile: mobileBuild, web: webBuild, conformance: conformanceBuild };
  return {
    define: {
      __SDK_CORE_VERSION__: JSON.stringify(packageJson.version),
    },
    resolve: {
      alias: {
        "@": resolve(__dirname, "src"),
      },
    },
    build: builds[target],
    plugins: {
      web: [
        {
          ...dts({
            rollupTypes: false,
            include: ["src/**/*.ts"],
            exclude: [
              "src/**/*.test.ts",
              "src/tests/**",
              "src/**/tests/**",
              "src/**/__mocks__/**",
              "src/publish/**",
            ],
            beforeWriteFile: rewriteNodeNextDtsSpecifiers,
          }),
          // Declarations need a full TypeScript program, so an in-memory build (the tests') skips them.
          apply: (config, { command }) => command === "build" && config.build?.write !== false,
        } as VitestPluginOption,
      ],
      // Only the mobile file is published; the conformance build must never overwrite it.
      mobile: [
        publishMobileFilePlugin({
          outputDir: resolve(__dirname, "../../apps/web/public/js/sdk"),
          version: packageJson.version,
          protocol: PROTOCOL,
        }),
      ],
      conformance: [],
    }[target],
    test: {
      environment: "node",
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html", "lcov"],
        reportsDirectory: "./coverage",
        include: ["src/**/*.ts"],
        exclude: [
          "src/tests/**",
          "src/**/tests/**",
          "**/__mocks__/**",
          "**/*.test.*",
          "src/types/**",
          "src/mobile.ts",
          "src/web.ts",
          "src/conformance.ts",
        ],
      },
    },
  };
});
