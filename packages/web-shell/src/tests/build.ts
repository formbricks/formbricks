import { resolve } from "node:path";
import { type InlineConfig, type Rollup, build } from "vite";
import { UMD_WITHOUT_AMD_OUTPUT } from "../../../vite-plugins/umd-without-amd";

const PACKAGE_ROOT = resolve(__dirname, "../..");
const OLD_JS_CORE_ROOT = resolve(PACKAGE_ROOT, "../js-core");

const buildOneChunk = async (config: InlineConfig): Promise<Rollup.OutputChunk> => {
  const result = await build({ ...config, logLevel: "silent" });
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
  const chunks = outputs
    .flatMap((output) => output.output)
    .filter((item): item is Rollup.OutputChunk => item.type === "chunk");
  if (chunks.length !== 1) throw new Error(`Expected one file, got ${chunks.length.toString()}`);
  return chunks[0];
};

const buildOneFile = async (config: InlineConfig): Promise<string> => (await buildOneChunk(config)).code;

/** `/js/sdk/web.umd.cjs`, built in memory with this package's own config, as `pnpm build` does. */
export const buildWebShellFile = (): Promise<string> =>
  buildOneFile({
    configFile: resolve(PACKAGE_ROOT, "vite.config.ts"),
    root: PACKAGE_ROOT,
    mode: "test",
    build: { write: false },
  });

/**
 * `/js/sdk/web-debug.js`, the debug panel, built in memory as `pnpm build`'s second pass does. The copy
 * plugin publishes `index-debug.js` as `web-debug.js`.
 */
export const buildDebugPanelFile = (): Promise<Rollup.OutputChunk> =>
  buildOneChunk({
    configFile: resolve(PACKAGE_ROOT, "vite.config.ts"),
    root: PACKAGE_ROOT,
    mode: "debug-panel",
    build: { write: false },
  });

/**
 * `/js/sdk/web-popup.js`, the Pop-up's drawing code, built in memory as `pnpm build`'s first pass does. That
 * pass's publish plugin (`src/publish`) publishes `index-popup.js` as `web-popup.js`.
 */
export const buildPopupDrawingFile = (): Promise<Rollup.OutputChunk> =>
  buildOneChunk({
    configFile: resolve(PACKAGE_ROOT, "vite.config.ts"),
    root: PACKAGE_ROOT,
    mode: "popup-drawing",
    build: { write: false },
  });

/**
 * `/js/formbricks.umd.cjs`, the old JS Core, built in memory from its sources the way its own config does
 * (UMD, global `formbricks`). Its config file also writes types and copies files, so it is not used here.
 */
export const buildOldJsCoreFile = (): Promise<string> =>
  buildOneFile({
    configFile: false,
    root: OLD_JS_CORE_ROOT,
    resolve: { alias: { "@": resolve(OLD_JS_CORE_ROOT, "src") } },
    build: {
      write: false,
      rollupOptions: { output: { inlineDynamicImports: true, ...UMD_WITHOUT_AMD_OUTPUT } },
      lib: {
        entry: resolve(OLD_JS_CORE_ROOT, "src/index.ts"),
        name: "formbricks",
        formats: ["umd"],
        fileName: "index",
      },
    },
  });
