/// <reference types="vitest" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import type { ViteUserConfig } from "vitest/config";
import { copyCompiledAssetsPlugin } from "../vite-plugins/copy-compiled-assets";
import { computeSurveyRendererHash } from "../vite-plugins/survey-renderer-hash";
import { UMD_WITHOUT_AMD_OUTPUT } from "../vite-plugins/umd-without-amd";

type VitestPluginOption = NonNullable<ViteUserConfig["plugins"]>[number];

const packageJson = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};

/**
 * The survey renderer the web shell loads, as @formbricks/surveys builds it; served as `/js/surveys.umd.cjs`.
 * turbo.json edges `@formbricks/web-shell#build` to `@formbricks/surveys#build`, so the renderer is built
 * first and a renderer change also invalidates this build. That edge is what carries the hash.
 */
const SURVEY_RENDERER_PATH = resolve(__dirname, "../surveys/dist/index.umd.cjs");

/**
 * The debug panel is its own file, built in a second pass (`vite build --mode debug-panel`), so the SDK
 * every visitor downloads carries none of it; the shell loads it only under `?formbricksDebug=true`. The
 * copy plugin renames `index-debug.js` to `apps/web/public/js/sdk/web-debug.js`.
 */
const DEBUG_PANEL_MODE = "debug-panel";

const debugPanelBuild = {
  emptyOutDir: false,
  lib: {
    entry: resolve(__dirname, "src/debug-panel/index.ts"),
    name: "formbricksDebugPanel",
    formats: ["iife" as const],
    fileName: () => "index-debug.js",
  },
};

const webShellBuild = {
  emptyOutDir: false,
  rollupOptions: {
    output: { inlineDynamicImports: true, ...UMD_WITHOUT_AMD_OUTPUT },
  },
  lib: {
    entry: resolve(__dirname, "src/index.ts"),
    name: "formbricks",
    formats: ["umd" as const],
    fileName: "index",
  },
};

/**
 * One file, `dist/index.umd.cjs`, with SDK Core's web build inside, copied to
 * `apps/web/public/js/sdk/web.umd.cjs`, and the debug panel beside it (`web-debug.js`). The UMD wrapper
 * assigns the global `formbricks` like the old JS Core's file does; the shell has already claimed it by
 * then (`src/lib/global.ts`), and the same value written again is ignored quietly.
 */
export default defineConfig(({ command, mode }) => ({
  define: {
    __WEB_SHELL_VERSION__: JSON.stringify(packageJson.version),
    // Production builds only: dev builds and tests fall back to `?v=dev` (see `lib/renderer.ts`).
    ...(command === "build" && mode === "production"
      ? {
          __FB_SURVEY_RENDERER_HASH__: JSON.stringify(
            computeSurveyRendererHash({
              rendererPath: SURVEY_RENDERER_PATH,
              packageName: "@formbricks/web-shell",
            })
          ),
        }
      : {}),
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  build: mode === DEBUG_PANEL_MODE ? debugPanelBuild : webShellBuild,
  plugins: [
    copyCompiledAssetsPlugin({
      filename: "web",
      outputSubDir: "sdk",
      distDir: resolve(__dirname, "dist"),
      skipDirectoryCheck: true,
    }) as VitestPluginOption,
  ],
  test: {
    environment: "jsdom",
    // Node 25+ defines its own global localStorage and sessionStorage (undefined without
    // --localstorage-file), and they shadow jsdom's. Tests get jsdom's storage, as in apps/web.
    execArgv: ["--no-webstorage"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/tests/**", "**/__mocks__/**", "**/*.test.*", "src/index.ts", "src/debug-panel/index.ts"],
    },
  },
}));
