/// <reference types="vitest" />
import { defineConfig } from "vite";
import dts from "vite-plugin-dts";
import tsconfigPaths from "vite-tsconfig-paths";
import { rewriteNodeNextDtsSpecifiers } from "../vite-plugins/node-next-dts";

// NOTE: Tailwind is compiled via PostCSS (postcss.config.mjs), NOT the
// @tailwindcss/vite plugin. The #fbjs-scoping plugins must run after Tailwind
// emits its CSS, and PostCSS guarantees that ordering. See postcss.config.mjs.

/**
 * Plugin to strip "use client" directives from bundled dependencies.
 *
 * This fixes warnings from Radix UI and other packages that include "use client"
 * directives for Next.js React Server Components compatibility. When Vite bundles
 * these packages, it emits warnings because module-level directives aren't supported
 * in the bundled output.
 *
 * The "use client" directive is only relevant for Next.js RSC and doesn't affect
 * our library build, so it's safe to remove during bundling.
 *
 * Related issue: https://github.com/TanStack/query/issues/5175
 */
export default defineConfig({
  build: {
    // Keep dist when running watch so surveys (and others) can resolve types during parallel go
    emptyOutDir: false,
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
    },
    rollupOptions: {
      external: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        /^@formkit\/auto-animate/,
        /^@radix-ui/,
        "class-variance-authority",
        "clsx",
        /^date-fns/,
        "isomorphic-dompurify",
        "lucide-react",
        /^react-day-picker/,
        "tailwind-merge",
      ],
      output: {
        preserveModules: true,
        preserveModulesRoot: "src",
        entryFileNames: "[name].js",
      },
    },
  },
  plugins: [
    tsconfigPaths(),
    dts({
      include: ["src"],
      exclude: ["**/*.stories.tsx", "**/*.test.ts", "**/story-helpers.tsx"],
      beforeWriteFile: rewriteNodeNextDtsSpecifiers,
    }),
  ],
  test: {
    environment: "node",
    globals: true,
    include: ["src/**/*.test.ts"],
    // `lintFixtures` (packages/config-oxlint/testing.mjs) writes throwaway `oxlint-fixtures-*/` dirs,
    // some holding `*.test.ts` files, and deletes them while other suites collect (ENG-7783).
    exclude: ["dist/**", "node_modules/**", "**/oxlint-fixtures-*/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html", "lcov"],
      reportsDirectory: "./coverage",
      include: ["src/lib/**/*.ts"],
      exclude: ["**/*.test.ts", "**/*.stories.tsx"],
    },
  },
});
