// PROTOTYPE (ENG-8637), throwaway. Bundles the Fastify and Hono servers for plain Node, the way
// `vite.authzed-cli.config.mts` already bundles the AuthZed CLI: SSR build, everything inlined,
// `server-only` aliased to the repo's empty module, and `next/headers` / `next/server` to the shims.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here(".."),
  plugins: [tsconfigPaths({ root: here("..") })],
  resolve: {
    conditions: ["react-server", "node", "import", "default"],
    alias: {
      "server-only": here("../scripts/docker/server-only-empty.ts"),
      "next/headers": here("./shared/next-headers-shim.ts"),
      "next/server": here("./shared/next-server-shim.ts"),
    },
  },
  build: {
    copyPublicDir: false,
    emptyOutDir: true,
    minify: false,
    outDir: here("./dist"),
    ssr: true,
    target: "node26",
    rollupOptions: {
      input: { fastify: here("./fastify/server.ts"), hono: here("./hono/server.ts") },
      output: { chunkFileNames: "chunks/[name]-[hash].mjs", entryFileNames: "[name].mjs" },
    },
  },
  ssr: { noExternal: true, resolve: { conditions: ["react-server", "node", "import", "default"] } },
});
