import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { type Plugin, type PluginOption, type Rollup, build, loadConfigFromFile } from "vite";

export const PACKAGE_ROOT = resolve(__dirname, "../..");

export interface TBuiltFile {
  code: string;
  /** Every module the bundler put in the file. */
  moduleIds: string[];
  sha256: string;
}

/** vite-plugin-dts's name. */
const DECLARATIONS_PLUGIN = "vite:dts";

const isDeclarationsPlugin = (plugin: PluginOption): boolean =>
  (plugin as Plugin | undefined)?.name === DECLARATIONS_PLUGIN;

/**
 * Builds one SDK Core file in memory with the package's own `vite.config.ts`, so the boundary checks
 * never depend on a stale `dist/`. The JavaScript is what `pnpm build` writes; the type declarations are
 * left out. The web build's declaration plugin type-checks the whole package, which with coverage on costs
 * about 30 times the bundle itself and could outrun the boundary checks' hook timeout on a busy CI runner.
 */
export const buildInMemory = async (target: "mobile" | "web" | "conformance"): Promise<TBuiltFile> => {
  const loaded = await loadConfigFromFile(
    { command: "build", mode: target },
    resolve(PACKAGE_ROOT, "vite.config.ts"),
    PACKAGE_ROOT,
    "silent"
  );
  if (!loaded) throw new Error("Could not load vite.config.ts");
  const plugins = loaded.config.plugins ?? [];
  const kept = plugins.filter((plugin) => !isDeclarationsPlugin(plugin));
  // A renamed or nested plugin would slip through the filter and quietly bring the slow build back.
  if (target === "web" && kept.length === plugins.length) {
    throw new Error(`Found no "${DECLARATIONS_PLUGIN}" plugin to leave out of the web build`);
  }
  const result = await build({
    ...loaded.config,
    plugins: kept,
    configFile: false,
    root: PACKAGE_ROOT,
    mode: target,
    logLevel: "silent",
    build: { ...loaded.config.build, write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
  const chunks = outputs
    .flatMap((output) => output.output)
    .filter((item): item is Rollup.OutputChunk => item.type === "chunk");
  if (chunks.length !== 1) throw new Error(`Expected one ${target} file, got ${chunks.length.toString()}`);
  const [chunk] = chunks;
  return {
    code: chunk.code,
    moduleIds: chunk.moduleIds,
    sha256: createHash("sha256").update(chunk.code).digest("hex"),
  };
};
