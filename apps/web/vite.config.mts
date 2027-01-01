// vitest.config.ts
import react from "@vitejs/plugin-react";
import { PluginOption, loadEnv } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { configDefaults, defineConfig } from "vitest/config";
import { FIXTURE_DIR_EXCLUDE } from "@formbricks/config-oxlint/fixture-dirs";
import { isolateSingleWorker, recycledForks } from "./vitestPool.ts";
import { ByEnvironmentSequencer } from "./vitestSequencer.ts";

// CI runs the suite in shards (`vitest run --shard=<i>/<n> --reporter=blob`, see
// .github/workflows/test.yml) and merges them with `vitest run --merge-reports --coverage`. A shard
// covers a fraction of the files, so its own coverage would fail every threshold below, and its reports
// are discarded anyway: it only records its coverage in the blob report, and the merge writes the
// reports and checks the thresholds against the whole suite.
const isShardRun = process.argv.some((arg) => arg.startsWith("--shard"));

/**
 * Unit tests that run a package which keeps state of its own between files, out of vitestRunner.ts's reach.
 * Each gets a worker to itself.
 */
const OWN_WORKER_TESTS = [
  // @boxyhq/saml-jackson runs for real here, and keeps its SAML options in the package.
  "modules/ee/auth/saml/**/*.test.ts",
  // The real Sentry SDK runs here: it patches fetch and history once per process, for good.
  "lib/sentry/url-credentials-*.test.ts",
];

export default defineConfig({
  test: {
    // Integration tests run only via `pnpm test:integration` (vitest.integration.config.mts) against a
    // real Postgres + Redis; the unit config mocks the DB, so they must be excluded here (ENG-1054).
    // Lint tests write throwaway `*.test.ts` fixtures here (@formbricks/config-oxlint/fixture-dirs).
    exclude: [
      "playwright/**",
      "node_modules/**",
      ".next/**",
      "**/*.integration.test.ts",
      FIXTURE_DIR_EXCLUDE,
    ],
    setupFiles: ["./vitestSetup.ts"],
    // Generates the gitignored link-survey locale subsets the language switch imports (ENG-8008).
    globalSetup: ["./vitestGlobalSetup.ts"],
    env: loadEnv("", process.cwd(), ""),
    // Node 25+ defines its own global localStorage and sessionStorage (undefined without
    // --localstorage-file), and they shadow jsdom's in the component tests. Tests get jsdom's storage.
    execArgv: ["--no-webstorage"],
    // Node test files share a worker, so node_modules load once per worker and not once per file: that loading took
    // about twice as long as the tests. vitestRunner.ts clears what one file could leave for the next.
    isolate: false,
    pool: recycledForks,
    runner: "./vitestRunner.ts",
    sequence: { sequencer: ByEnvironmentSequencer },
    // Environment selection (ENG-1680): Vitest 4 removed `environmentMatchGlobs`, so environments
    // are assigned via projects. *.test.ts run in node; *.test.tsx (component tests) run in jsdom
    // automatically - no `@vitest-environment` pragma needed.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          exclude: [
            "playwright/**",
            "node_modules/**",
            ".next/**",
            "**/*.integration.test.ts",
            "**/*.test.tsx",
            "**/*.rsc.test.ts",
            ...OWN_WORKER_TESTS,
          ],
        },
      },
      {
        extends: true,
        test: { name: "own-worker", environment: "node", include: OWN_WORKER_TESTS, isolate: true },
      },
      {
        extends: true,
        test: {
          name: "components",
          environment: "jsdom",
          include: ["**/*.test.tsx"],
        },
      },
      {
        // ENG-2444: the `page` authorization surface lives in a React `cache()` slot, and `cache` only
        // does anything in the react-server build — the default build ships it as a permanent no-op,
        // and the shared vitestSetup mocks it to identity on top of that. So the `unit` project cannot
        // exercise this surface at all. Here React resolves the way Next.js resolves it for RSC, so
        // the real implementation runs. `ssr.resolve.conditions` is the knob that works: Vitest loads
        // test modules through the SSR environment, so a top-level `resolve.conditions` is ignored.
        //
        // Deliberately NOT `extends: true`: that merges the root `setupFiles`, which import
        // react-dom/client (forbidden under the react-server condition) and mock `cache` away.
        plugins: [tsconfigPaths()],
        ssr: { resolve: { conditions: ["react-server", "node", "import", "default"] } },
        test: {
          name: "rsc",
          environment: "node",
          include: ["**/*.rsc.test.ts"],
          exclude: [...configDefaults.exclude, FIXTURE_DIR_EXCLUDE],
          env: loadEnv("", process.cwd(), ""),
          setupFiles: ["./vitestSetup.rsc.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8", // Use V8 as the coverage provider
      reporter: isShardRun ? [] : ["text", "html", "lcov"], // Generate text summary and HTML reports
      reportsDirectory: "./coverage", // Output coverage reports to the coverage/ directory
      include: [
        "app/**/*.ts",
        "modules/**/*.ts",
        "lib/**/*.ts",
        "lingodotdev/**/*.ts",
        "instrumentation-client.ts",
        "instrumentation-node-config.ts",
        "instrumentation-jobs.ts",
        "proxy.ts",
        "server/**/*.ts",
      ],
      // ENG-2432: `**/route.{ts,tsx}`, `**/actions.ts` and `**/action.ts` used to sit in this list, so
      // the API route handlers and server actions — the layer that does authorization and input
      // validation — were the only backend code outside the coverage gate. They are ordinary exported
      // async functions; the ones that hold logic are unit-testable like anything else. `**/*.tsx`
      // still covers `route.tsx`.
      exclude: [
        // Build and configuration files
        "**/.next/**", // Next.js build output
        "**/*.config.{js,ts,mjs,mts,cjs}", // All configuration files
        "**/Dockerfile", // Dockerfiles
        "**/vitestSetup.ts", // Vitest setup files
        "**/*.setup.*", // Setup files

        // Test and mock related files
        "**/*.spec.*", // Test files
        "**/*.test.*", // Test files
        "**/*.bench.*", // Benchmarks (vitest.bench.config.mts)
        "**/*.mock.*", // Mock files
        "**/mocks/**", // Mock directories
        "**/__mocks__/**", // Jest-style mock directories
        "**/__fixtures__/**", // Test fixtures and the builders that make them
        "**/playwright/**", // Playwright E2E test files

        // TSX files (covered by E2E tests)
        "**/*.tsx", // All TSX/React component files

        // Next.js specific files
        "**/middleware.ts", // Next.js middleware
        "**/instrumentation.ts", // Next.js instrumentation files
        "**/instrumentation-node.ts", // Next.js Node.js instrumentation files

        // Documentation and static files
        "**/openapi.ts", // OpenAPI spec files
        "**/openapi-document.ts", // OpenAPI-related document files
        "**/*.json", // JSON files
        "**/*.mdx", // MDX files
        "**/*.css", // CSS files

        // Type definitions and constants
        "**/types/**", // Type definition folders
        "**/types.ts", // Files named 'types.ts'
        "**/constants.ts", // Constants files

        // Server-side code
        "lib/env.ts", // Environment configuration
        "lib/env-client.ts", // Environment configuration (client-safe)
        "**/cache.ts", // Cache files
        "**/cache/**", // Cache directories

        // UI Components and Templates
        "**/stories.*", // Storybook files
        "**/templates.ts", // Workspace-specific template files
        "modules/ui/components/icons/*", // Icon components
        "modules/ui/components/icons/**", // Icon components (nested)

        // Feature-specific modules
        "app/**/billing-confirmation/**", // Billing confirmation pages
        "modules/ee/billing/**", // Enterprise billing features
        "modules/survey/multi-language-surveys/**", // Multi-language survey features
        "modules/email/**", // Email functionality
        "modules/integrations/**", // Integration modules
        "modules/setup/**/intro/**", // Setup intro pages
        "modules/setup/**/signup/**", // Setup signup pages
        "modules/setup/**/layout.tsx", // Setup layouts
        "modules/ee/contacts/components/**", // Contact components

        // Third-party integrations
        "lib/slack/**", // Slack integration
        "lib/notion/**", // Notion integration
        "lib/googleSheet/**", // Google Sheets integration
        "app/api/google-sheet/**", // Google Sheets API
        "app/api/billing/**", // Billing API
        "lib/airtable/**", // Airtable integration
        "app/api/v1/integrations/**", // Integration APIs

        // Specific components
        "modules/auth/lib/mock-data.ts", // Mock data for authentication
        // Better Auth instance + wiring — exercised by the integration suite (real Postgres), not unit
        // tests, so they are excluded from the unit-coverage gate below (ENG-1054).
        "modules/auth/lib/auth.ts",
        "modules/auth/lib/auth-client.ts",
        "modules/auth/lib/better-auth-email-verification.ts",
        "packages/js-core/src/index.ts", // JS Core index file

        // Other
        "**/scripts/**", // Utility scripts
        "modules/auth/lib/cutover/**", // One-time ENG-1054 cutover migration scripts (run once, not app runtime)
        "**/*.mjs", // ES modules
      ],
      thresholds: isShardRun
        ? undefined
        : {
            // ENG-1054: keep the new Better Auth code well-tested. Glob aggregate (not perFile) so a single
            // thin file can't trip the gate; the integration-only BA instance/wiring is excluded above.
            "modules/auth/lib/**": { statements: 80, branches: 80, functions: 80, lines: 80 },
            // ENG-1718: keep the AuthZed client, projections, and backfill/repair tooling well-tested —
            // this code rewrites the authorization graph. Glob aggregate (not perFile) so a single thin
            // file can't trip the gate. `**/scripts/**` is excluded above, so every decision the tooling
            // makes (argv parsing, scoping, classification, prune guards, exit codes) lives under
            // lib/authzed and is covered here; apps/web/scripts/authzed-*.ts stay thin argv shims.
            "lib/authzed/**": { statements: 80, branches: 80, functions: 80, lines: 80 },
          },
    },
  },
  plugins: [tsconfigPaths(), react() as PluginOption, isolateSingleWorker],
});
