import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { type Rollup, build } from "vite";

export const PACKAGE_ROOT = resolve(__dirname, "../..");

export interface TBuiltFile {
  code: string;
  /** Every module the bundler put in the file. */
  moduleIds: string[];
  sha256: string;
}

/**
 * Builds one SDK Core file in memory with the package's own `vite.config.ts`, the same code `pnpm build`
 * writes, so the boundary checks never depend on a stale `dist/`. Nothing is written or published, and the
 * web build skips its type declarations: they are slow to generate and nothing here reads them.
 */
export const buildInMemory = async (target: "mobile" | "web" | "conformance"): Promise<TBuiltFile> => {
  const result = await build({
    configFile: resolve(PACKAGE_ROOT, "vite.config.ts"),
    root: PACKAGE_ROOT,
    mode: target,
    logLevel: "silent",
    build: { write: false },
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
