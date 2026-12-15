import { resolve } from "node:path";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  build: {
    copyPublicDir: false,
    emptyOutDir: true,
    outDir: "dist/openapi",
    rollupOptions: {
      output: {
        entryFileNames: "openapi-document.mjs",
      },
    },
    ssr: resolve(__dirname, "../../modules/api/v2/openapi-document.ts"),
    target: "node26",
  },
  plugins: [tsconfigPaths()],
  ssr: {
    noExternal: [/^@formbricks\//],
  },
});
