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
