import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { checkFrameworkImports, checkFrontendModules, isFrontendModule } from "./server/framework-imports";

const appRoot = fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "");
const file = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// The API server bundle (ADR 0130, 0131): API handlers built without Next.js.
export default defineConfig({
  plugins: [
    tsconfigPaths(),
    {
      // The one module that reads the request through Next.js is replaced by one that has no
      // framework to ask (ADR 0131).
      name: "replace-request-host",
      enforce: "pre",
      async resolveId(source, importer, options) {
        if (!importer || !source.endsWith("/host")) return null;
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        return resolved?.id === file("./lib/request-scope/host.ts") ? file("./server/request-host.ts") : null;
      },
    },
    {
      // ENG-8712: the bundle is the proof that API code builds without the frontend framework.
      name: "check-framework-imports",
      generateBundle() {
        const externals = new Map<string, string[]>();
        for (const id of this.getModuleIds()) {
          const info = this.getModuleInfo(id);
          if (!info?.isExternal) continue;
          externals.set(
            id,
            [...info.importers, ...info.dynamicImporters].map((importer) =>
              importer.replace(`${appRoot}/`, "")
            )
          );
        }
        const frontend: string[] = [];
        for (const id of this.getModuleIds()) {
          if (!id.startsWith(`${appRoot}/`) || id.includes("/node_modules/")) continue;
          const info = this.getModuleInfo(id);
          const path = id.replace(`${appRoot}/`, "").replace(/\?.*$/, "");
          if (info && !info.isExternal && isFrontendModule(path, info.code)) frontend.push(path);
        }
        // Read by scripts/api-server/check-externals.mjs, which loads each one as Node will.
        this.emitFile({
          type: "asset",
          fileName: "externals.json",
          source: JSON.stringify([...externals.keys()].sort((left, right) => left.localeCompare(right))),
        });
        const problems = [...checkFrameworkImports(externals), ...checkFrontendModules(frontend)];
        if (problems.length > 0) {
          this.error(`The API server bundle depends on the frontend:\n  ${problems.join("\n  ")}`);
        }
      },
    },
  ],
  resolve: {
    alias: {
      "server-only": file("./scripts/docker/server-only-empty.ts"),
    },
  },
  ssr: {
    // Published with imports Node's ES module loader rejects (no file extensions), so it is bundled.
    noExternal: ["@cubejs-client/core"],
  },
  build: {
    copyPublicDir: false,
    emptyOutDir: true,
    outDir: "dist/api-server",
    ssr: "server/main.ts",
    target: "node26",
    rollupOptions: {
      output: {
        chunkFileNames: "chunks/[name]-[hash].mjs",
        entryFileNames: "index.mjs",
      },
    },
  },
});
