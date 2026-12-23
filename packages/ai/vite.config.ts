/// <reference types="vitest" />
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "."),
    },
  },
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "formbricksAi",
      fileName: "index",
      formats: ["es"],
    },
    rollupOptions: {
      external: [
        ...builtinModules,
        ...builtinModules.map((m) => `node:${m}`),
        "ai",
        "undici",
        "@ai-sdk/amazon-bedrock",
        "@ai-sdk/azure",
        "@ai-sdk/google-vertex",
        "@ai-sdk/openai-compatible",
        "@aws-sdk/credential-providers",
        "@formbricks/logger",
        "node:crypto",
      ],
    },
    emptyOutDir: false,
  },
  test: {
    environment: "node",
    globals: true,
    // Exercise the isolation check even when the host has no AI settings.
    env: { AI_TEST_SENTINEL: "present" },
    setupFiles: ["./src/__mocks__/environment.ts"],
    unstubEnvs: true,
    // Let wire tests replace only authentication while exercising the real Vertex serializer.
    server: { deps: { inline: ["@ai-sdk/google-vertex"] } },
    coverage: {
      reporter: ["text", "json", "html", "lcov"],
      exclude: ["**/__mocks__/**"],
    },
  },
});
