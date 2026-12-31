import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { checkFrameworkImports } from "./server/framework-imports";

const appRoot = fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "");
const file = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// The API server bundle (ADR 0130, 0131): API handlers built without Next.js.
export default defineConfig({
  plugins: [
    tsconfigPaths(),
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
        const problems = checkFrameworkImports(externals);
        if (problems.length > 0) {
          this.error(`Framework imports in the API server bundle:\n  ${problems.join("\n  ")}`);
        }
      },
    },
  ],
  resolve: {
    alias: {
      "server-only": file("./scripts/docker/server-only-empty.ts"),
    },
  },
  build: {
    copyPublicDir: false,
    emptyOutDir: true,
    outDir: "dist/api-server",
    ssr: "server/route-modules.ts",
    target: "node26",
    rollupOptions: {
      output: {
        chunkFileNames: "chunks/[name]-[hash].mjs",
        entryFileNames: "index.mjs",
      },
    },
  },
});
