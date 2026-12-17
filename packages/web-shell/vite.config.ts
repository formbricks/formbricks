/// <reference types="vitest" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import type { ViteUserConfig } from "vitest/config";
import { copyCompiledAssetsPlugin } from "../vite-plugins/copy-compiled-assets";
import { computeSurveyRendererHash } from "../vite-plugins/survey-renderer-hash";
import { UMD_WITHOUT_AMD_OUTPUT } from "../vite-plugins/umd-without-amd";
import {
  POPUP_DRAWING_DIST_DIR,
  POPUP_DRAWING_FILE_NAME,
  hashPopupDrawing,
  publishPopupDrawingPlugin,
} from "./src/publish/publish-popup-drawing";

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

/**
 * The Pop-up's drawing code is its own file too (ADR 0109), built in a pass before the shell's
 * (`vite build --mode popup-drawing`) into `dist/popup/`, which the copy plugin leaves alone. That pass
 * publishes it under its content hash, `apps/web/public/js/sdk/web-popup-<sha12>.js`, and the shell's
 * pass inlines the same hash as the file name it loads. Every page loads the shell; only one that shows a
 * Pop-up loads this.
 */
const POPUP_DRAWING_MODE = "popup-drawing";
const POPUP_DRAWING_DIR = resolve(__dirname, "dist", POPUP_DRAWING_DIST_DIR);
const POPUP_DRAWING_PATH = resolve(POPUP_DRAWING_DIR, POPUP_DRAWING_FILE_NAME);

/** Where the Formbricks server serves `/js/sdk/` from. */
const PUBLIC_SDK_DIR = resolve(__dirname, "../../apps/web/public/js/sdk");

/** The drawing code's content hash, from the file its pass built. */
const readPopupDrawingHash = (): string => {
  let file: Buffer;
  try {
    file = readFileSync(POPUP_DRAWING_PATH);
  } catch (error) {
    throw new Error(
      `The Pop-up's drawing code ${POPUP_DRAWING_PATH} is missing, so its hash cannot be inlined. ` +
        "Run `pnpm build` in packages/web-shell, which builds it first.",
      { cause: error }
    );
  }
  return hashPopupDrawing(file);
};

const popupDrawingBuild = {
  outDir: POPUP_DRAWING_DIR,
  emptyOutDir: true,
  lib: {
    entry: resolve(__dirname, "src/popup-drawing/index.ts"),
    name: "formbricksPopupDrawing",
    formats: ["iife" as const],
    fileName: () => "index-popup.js",
  },
};

const BUILDS: Record<string, typeof debugPanelBuild & { outDir?: string }> = {
  [DEBUG_PANEL_MODE]: debugPanelBuild,
  [POPUP_DRAWING_MODE]: popupDrawingBuild,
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
 * `apps/web/public/js/sdk/web.umd.cjs`, and the Pop-up's drawing code (`web-popup-<sha12>.js`) and the
 * debug panel (`web-debug.js`) beside it. The UMD wrapper
 * assigns the global `formbricks` like the old JS Core's file does; the shell has already claimed it by
 * then (`src/lib/global.ts`), and the same value written again is ignored quietly.
 */
export default defineConfig(({ command, mode }) => ({
  define: {
    __WEB_SHELL_VERSION__: JSON.stringify(packageJson.version),
    // Dev builds too, so a rebuilt drawing file is never served under a name a browser cached before.
    ...(command === "build" && (mode === "production" || mode === "dev")
      ? { __FB_POPUP_DRAWING_HASH__: JSON.stringify(readPopupDrawingHash()) }
      : {}),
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
  build: BUILDS[mode] ?? webShellBuild,
  plugins: [
    mode === POPUP_DRAWING_MODE
      ? (publishPopupDrawingPlugin(PUBLIC_SDK_DIR) as VitestPluginOption)
      : (copyCompiledAssetsPlugin({
          filename: "web",
          outputSubDir: "sdk",
          distDir: resolve(__dirname, "dist"),
          skipDirectoryCheck: true,
        }) as VitestPluginOption),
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
      exclude: ["src/tests/**", "**/*.test.*", "src/index.ts", "src/debug-panel/index.ts"],
    },
  },
}));
