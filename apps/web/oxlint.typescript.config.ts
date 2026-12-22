import type { OxlintOverride } from "oxlint";
import { SONAR_PARITY_TYPED_EXCLUDES, TEST_FILES } from "@formbricks/config-oxlint/sonar-parity";

export const typescriptOverrides: OxlintOverride[] = [
  {
    /*
     * The type-aware half of typescript-eslint's recommendedTypeChecked runs here at "error"
     * (the `next` tier). The rules below that are "off" still have a backlog, counted when they
     * were turned on (ENG-7329); each is promoted when its count reaches zero.
     */
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      // 1,807: mostly test mocks typed through vi.fn() without a signature.
      "typescript/no-unsafe-assignment": "off",
      // 1,446, nearly all in tests.
      "typescript/no-unsafe-member-access": "off",
      // 394 when counted. Only tests under app/api/internal/ still have a backlog.
      "typescript/no-unsafe-return": "off",
      // 226.
      "typescript/no-unsafe-argument": "off",
      // Test mocks need to keep returning promises. Enforce by directory (ENG-8004).
      "typescript/require-await": "off",
      // Async JSX event handlers (`onClick={async () => …}`) are React's convention, so they stay
      // allowed. Any other promise passed where a void callback is expected handles its own
      // rejection (ENG-7412).
      "typescript/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      // The Sonar-parity type-aware rule (`sonarParityTyped()` in the `next` tier) with a
      // backlog, counted outside tests on 2026-12-09 (ENG-7882).
      // 361, S6606 (ENG-7415). Everything but modules/survey enforces it in the overrides below
      // (ENG-7970, ENG-7976, ENG-7977).
      "typescript/prefer-nullish-coalescing": "off",
    },
  },
  {
    // An `async` function that neither awaits nor returns a promise wraps a plain value in one for
    // no reason. A stub whose signature requires a promise returns `Promise.resolve(…)`. A hook or
    // handler a library types as async, or a guard that blocks by rejecting, keeps `async` with an
    // inline disable that says so. Separate overrides cover tests by directory.
    files: ["**/*.{ts,tsx,mts,cts}"],
    excludeFiles: [...TEST_FILES, "**/playwright/**", "integration/**"],
    rules: { "typescript/require-await": "error" },
  },
  {
    // Internal API tests (ENG-7999). The 48 sites in surveys/ are still to do.
    files: TEST_FILES.map((glob) => `app/api/internal/${glob}`),
    excludeFiles: ["app/api/internal/surveys/**"],
    rules: { "typescript/require-await": "error" },
  },
  {
    // Enforce require-await in v3 tests as the backlog clears (ENG-7998).
    files: TEST_FILES.map((glob) => `app/api/v3/${glob}`),
    excludeFiles: [
      "app/api/v3/{action-classes,brand-kits,charts,contact-attribute-keys,contacts,creatives,dashboards}/**",
      // 43 sites remain in these three directories.
      "app/api/v3/{contact-directories,taxonomy,workflows}/**",
    ],
    rules: { "typescript/require-await": "error" },
  },
  {
    files: TEST_FILES.map((glob) => `modules/{account,ai,analysis,auth,billing}/${glob}`),
    rules: { "typescript/require-await": "error" },
  },
  {
    // `a || b` falls back on "", 0 and false too; `a ?? b` only on null and undefined (S6606,
    // ENG-7970). A site where the wider fallback is meant keeps `||` with an inline disable and its
    // reason. modules/survey (ENG-8248) is still to do; the last piece removes the "off" above and these
    // overrides.
    files: [
      "modules/{account,ai,analysis,api,auth,billing,brand-kits,core,custom-css,deletion-cleanup,ee}/**/*.{ts,tsx}",
    ],
    excludeFiles: SONAR_PARITY_TYPED_EXCLUDES,
    rules: { "typescript/prefer-nullish-coalescing": "error" },
  },
  {
    // The same rule for modules/ email through workspaces, upsell included (ENG-7976). survey/ is
    // left out: it still has 55 sites (ENG-8248).
    files: [
      "modules/{email,embedded-data,entitlements,envoy-auth,gateway-auth,hub,integrations,mcp,organization,response-pipeline,settings,setup,show-conditions,storage,survey-invites,traefik-auth,ui,upsell,workspaces}/**/*.{ts,tsx}",
    ],
    excludeFiles: SONAR_PARITY_TYPED_EXCLUDES,
    rules: { "typescript/prefer-nullish-coalescing": "error" },
  },
  {
    // apps/web outside modules/: app/, lib/, lingodotdev/, scripts/ and the root-level source files
    // (ENG-7977). Same rule and exceptions as the overrides above. The root files carry `./`: a
    // pattern without a directory matches at any depth, modules/ included.
    files: ["{app,lib,lingodotdev,scripts}/**/*.{ts,tsx,mts,cts}", "./instrumentation*.ts", "./proxy.ts"],
    excludeFiles: SONAR_PARITY_TYPED_EXCLUDES,
    rules: { "typescript/prefer-nullish-coalescing": "error" },
  },
  {
    // App tests outside the separate v3 and internal API rollouts (ENG-8000).
    files: ["app/**/*.test.{ts,tsx}", "app/**/__tests__/**", "app/**/__mocks__/**"],
    excludeFiles: ["app/api/v3/**", "app/api/internal/**"],
    rules: { "typescript/require-await": "error" },
  },
  {
    // Enforce require-await in these EE tests while the rest of apps/web still has a backlog (ENG-8002).
    files: ["**/*.test.{ts,tsx}", "**/__tests__/**", "**/__mocks__/**"].map(
      (pattern) =>
        `modules/ee/{ai-translation,analysis,audit-logs,auth,billing,creatives,dashboard-access}/${pattern}`
    ),
    rules: { "typescript/require-await": "error" },
  },
  {
    // Enforce require-await in these EE tests as the web backlog is cleared (ENG-8003).
    files: TEST_FILES.map(
      (pattern) =>
        `modules/ee/{feedback-directory,license-check,mailing,member-attributes,quotas,role-management,sso,teams,two-factor-auth,unify-feedback,whitelabel}/${pattern}`
    ),
    rules: { "typescript/require-await": "error" },
  },
  {
    // Returning an `any` from a typed signature hides a wrong shape from every caller (ENG-7873).
    // Tests are enforced separately as each group reaches zero.
    files: ["**/*.{ts,tsx,mts,cts}"],
    excludeFiles: [...TEST_FILES, "**/playwright/**"],
    rules: { "typescript/no-unsafe-return": "error" },
  },
  {
    // Enforce in tests everywhere except app/api/internal/.
    files: TEST_FILES,
    excludeFiles: ["app/api/internal/**", "**/playwright/**"],
    rules: { "typescript/no-unsafe-return": "error" },
  },
  {
    // Unit tests and mocks in lib/, lingodotdev/ and the web root (ENG-8001).
    files: [
      "./*.test.{ts,tsx}",
      "./__tests__/**",
      "./__mocks__/**",
      ...TEST_FILES.map((glob) => `{lib,lingodotdev}/${glob}`),
    ],
    excludeFiles: ["**/*.integration.test.ts"],
    rules: { "typescript/require-await": "error" },
  },
  {
    // Enforce require-await as each group of tests clears its backlog (ENG-7997).
    files: TEST_FILES.map(
      (glob) => `app/api/v3/{brand-kits,charts,contact-attribute-keys,contacts,creatives,dashboards}/${glob}`
    ),
    rules: { "typescript/require-await": "error" },
  },
  {
    // A function that returns a value on one path and nothing on another (ENG-7872). `modules/`
    // still has a backlog (ENG-7871); once it reaches zero, drop this override and the "off" in oxlint.config.ts.
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    excludeFiles: ["modules/**"],
    rules: { "typescript/consistent-return": "error" },
  },
];
