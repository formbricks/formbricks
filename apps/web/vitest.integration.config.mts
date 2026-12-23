import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Deals the files out to shards in path order, one at a time, for CI's `--shard=<i>/<n>` jobs
 * (.github/workflows/integration-tests.yml).
 *
 * Vitest's own split orders files by a hash of their path and cuts that list into blocks, so where the
 * slow files land is chance: with four shards one drew both `modules/mcp` grant suites and most of the
 * OAuth ones, and ran twice as long as the others. Slow files sit together in a few directories, and
 * dealing in path order hands neighbours to different shards.
 */
class PathOrderSequencer extends BaseSequencer {
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return Promise.resolve(files);
    const assigned = [...files]
      .sort((a, b) => a.moduleId.localeCompare(b.moduleId, "en"))
      .filter((_file, position) => position % shard.count === shard.index - 1);
    return Promise.resolve(assigned);
  }
}

/**
 * Integration-test config (ENG-1054 Better Auth harness). Runs the REAL Better Auth handler against a
 * real Postgres (provisioned by integration/global-setup.ts) and the real Redis — NO database mock.
 *
 * Kept entirely separate from the unit config (vite.config.mts), whose vitestSetup.ts globally mocks
 * @formbricks/database. Run via `pnpm test:integration`.
 */
export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    alias: [
      // The app tsconfig excludes integration files (so `next build` doesn't typecheck the Boolean-
      // shaped tests / the generated-on-demand client), but that also stops vite-tsconfig-paths from
      // mapping `@/` for them — so map it explicitly here.
      { find: /^@\//, replacement: `${here}/` },
      // Alias ONLY the bare specifier (not the /prisma or /prisma-adapter subpaths) to the Boolean
      // test client, so the real Better Auth instance creates/reads Users with emailVerified as a
      // Boolean — see integration/db-boolean.ts + gen-boolean-client.mjs.
      { find: /^@formbricks\/database$/, replacement: resolve(here, "integration/db-boolean.ts") },
      // `@formbricks/database` ships RAW TypeScript for these two subpath patterns, so anything that
      // transitively imports one (the response and survey services both do, via
      // `@formbricks/database/types/error`) gets externalised to Node, which parses the `.ts` as
      // JavaScript and dies at module load with a bare `SyntaxError: Unexpected token ':'` — no stack,
      // no filename. Mapping them to source makes vite transform them instead. ENG-2103 records the
      // root cause and the real fix (stop shipping raw `.ts`), which is bigger than this harness.
      {
        find: /^@formbricks\/database\/types\/(.*)$/,
        replacement: resolve(here, "../../packages/database/types/$1.ts"),
      },
      {
        find: /^@formbricks\/database\/zod\/(.*)$/,
        replacement: resolve(here, "../../packages/database/zod/$1.ts"),
      },
    ],
  },
  test: {
    environment: "node",
    server: {
      deps: {
        // Load the built @formbricks/jobs bundle natively instead of inlining it. The dist is a minified
        // library build whose code contains a labeled statement named `z`; Vitest's SSR import rewrite
        // mistakes that label for the `z` binding imported from zod and rewrites it to
        // `__vite_ssr_import_N__.z: for (...)`, which is a SyntaxError. Every other consumer of the package
        // (Next.js, the unit suites' mocks) never transforms the dist, so nothing else is affected.
        external: [/\/packages\/jobs\/dist\//],
      },
    },
    globalSetup: ["./integration/global-setup.ts"],
    setupFiles: ["./integration/setup.ts"],
    include: ["**/*.integration.test.ts"],
    exclude: ["node_modules/**", ".next/**", "playwright/**"],
    // All files share one test database → run them serially (vitest 4: top-level option).
    fileParallelism: false,
    sequence: { sequencer: PathOrderSequencer },
    coverage: {
      provider: "v8",
      reporter: [["lcov", { projectRoot: resolve(here, "../..") }]],
      reportsDirectory: "./coverage-integration",
      include: [
        "app/**/*.ts",
        "lib/**/*.ts",
        "modules/**/*.ts",
        "lingodotdev/**/*.ts",
        "instrumentation*.ts",
      ],
      exclude: [
        "**/*.test.*",
        "**/*.spec.*",
        "**/__mocks__/**",
        "**/test-fixtures.*",
        "**/test-utils.*",
        "**/*.d.ts",
      ],
    },
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
