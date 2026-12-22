import { promises as fs } from "fs";
import { glob } from "glob";
import { dirname, resolve } from "path";
import { Plugin } from "vite";
import dts from "vite-plugin-dts";
import { ViteUserConfig, defineConfig } from "vitest/config";
import { rewriteNodeNextDtsSpecifiers } from "../vite-plugins/node-next-dts";

const copySqlMigrationsPlugin: Plugin = {
  name: "copy-sql-migrations",
  async writeBundle() {
    const sqlFiles = await glob("migration/**/migration.sql", { cwd: __dirname });

    await Promise.all(
      sqlFiles.map(async (file) => {
        const srcPath = resolve(__dirname, file);
        const destPath = resolve(__dirname, "dist", file);
        await fs.mkdir(dirname(destPath), { recursive: true });
        await fs.copyFile(srcPath, destPath);
      })
    );
  },
};

export default defineConfig(async (): Promise<ViteUserConfig> => {
  const migrationTsFiles = await glob("migration/**/migration.ts", { cwd: __dirname });
  const generatedPrismaTsFiles = await glob("generated/prisma/**/*.ts", { cwd: __dirname });
  const migrationEntries = migrationTsFiles.reduce((acc: Record<string, string>, file: string) => {
    const dir = dirname(file);
    const entryName = `${dir}/migration`;
    acc[entryName] = resolve(__dirname, file);
    return acc;
  }, {});

  return {
    test: {
      coverage: {
        reporter: ["text", "json", "html", "lcov"],
        exclude: ["**/__mocks__/**"],
      },
    },
    resolve: {
      alias: {
        "@": resolve(__dirname, "src"),
        // Before the package alias: the first matching prefix wins.
        "@formbricks/logger/loggable-error": resolve(__dirname, "../logger/src/loggable-error.ts"),
        "@formbricks/logger": resolve(__dirname, "../logger/src/index.ts"),
      },
    },
    ssr: {
      // Bundled rather than imported at runtime: the runtime image copies `node_modules` packages one by one
      // and doesn't carry `@noble/ciphers`, and the runner imports every data migration on every boot, so an
      // unresolvable import would stop all migrations (ENG-1825, `20261130130000_copy_legacy_two_factor`).
      noExternal: ["@noble/ciphers", "@noble/hashes"],
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/index.ts"),
          "src/prisma": resolve(__dirname, "src/prisma.ts"),
          "src/prisma-browser": resolve(__dirname, "src/prisma-browser.ts"),
          "src/prisma-adapter": resolve(__dirname, "src/prisma-adapter.ts"),
          // Imports the `src/prisma` entry rather than bundling its own copy: every `instanceof` guard
          // here is only sound while the whole monorepo shares one Prisma error class.
          "src/errors": resolve(__dirname, "src/errors.ts"),
          "scripts/apply-migrations": resolve(__dirname, "src/scripts/apply-migrations.ts"),
          "scripts/create-saml-database": resolve(__dirname, "src/scripts/create-saml-database.ts"),
          "scripts/upgrade-session": resolve(__dirname, "src/scripts/upgrade-session.ts"),
          "scripts/migration-runner": resolve(__dirname, "src/scripts/migration-runner.ts"),
          // Side-effect free, unlike migration-runner: the Helm Hub migration wait requires it to skip the
          // migrations apply-migrations deliberately never runs.
          "scripts/migration-phases": resolve(__dirname, "src/scripts/migration-phases.ts"),
          "scripts/wait-for-database": resolve(__dirname, "src/scripts/wait-for-database.ts"),
          "scripts/backfill-attribute-values": resolve(__dirname, "src/scripts/backfill-attribute-values.ts"),
          ...migrationEntries,
        },
        output: [
          {
            format: "esm",
            entryFileNames: "[name].js",
            chunkFileNames: "[name].js",
          },
          {
            format: "cjs",
            entryFileNames: "[name].cjs",
            chunkFileNames: "[name].cjs",
          },
        ],
        external: [
          // External dependencies that should not be bundled
          "@prisma/adapter-pg",
          "@prisma/client/runtime/client",
          "@prisma/client/runtime/index-browser",
          "pg",
          "zod",
          "zod-openapi",
          "@paralleldrive/cuid2",
          "uuid",
        ],
      },
      emptyOutDir: true,
      ssr: true, // Server-side rendering mode for Node.js
    },
    plugins: [
      dts({
        rollupTypes: false,
        include: [
          "src/index.ts",
          "src/scripts/upgrade-session.ts",
          // upgrade-session's published types re-export its session type from here.
          "src/scripts/advisory-lock-session.ts",
          "src/client.ts",
          "src/json-types.ts",
          "src/prisma.ts",
          "src/prisma-browser.ts",
          "src/prisma-adapter.ts",
          "src/errors.ts",
          // The declarations of `errors` import this enum; without it `dist/src/errors.d.ts` points at a file
          // that is not there, and a consumer's `skipLibCheck` turns `PrismaErrorType` into `any`.
          "types/error.ts",
          ...generatedPrismaTsFiles,
        ],
        entryRoot: ".",
        exclude: ["src/**/*.test.ts", "src/**/*.spec.ts", "migration/**/*"],
        insertTypesEntry: true,
        beforeWriteFile: rewriteNodeNextDtsSpecifiers,
      }),
      copySqlMigrationsPlugin,
    ],
  };
});
