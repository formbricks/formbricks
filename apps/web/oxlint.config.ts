import { defineConfig } from "oxlint";
import { compose, denyWarnings, jsPlugins, prismaClientRestriction } from "@formbricks/config-oxlint/base";
import next, { nextCacheRestriction } from "@formbricks/config-oxlint/next";
import {
  SONAR_PARITY_TYPED_EXCLUDES,
  TEST_FILES,
  stagedSeverity,
} from "@formbricks/config-oxlint/sonar-parity";

/*
 * Environment access goes through the validated env module (ENG-1685).
 *
 * `lib/env.ts` parses and type-checks every variable the app consumes at boot (next.config.mjs
 * imports it, so an invalid value fails the build/start instead of the first request that needs
 * it). Reading `process.env` anywhere else opts out of that check and gives contributors a second
 * convention to copy. Client components use `lib/env-client.ts` instead — see the note there.
 *
 * The selectors below cover the idiomatic spellings; they are a convention guardrail, not a
 * security boundary. Anything that hides `process` behind a binding still slips through
 * (`globalThis.process.env.X`, `const p = process; p.env.X`, `const { env } = process; env.X`),
 * because a lint selector cannot follow a value across assignments. Nobody reaches for those by
 * accident, and someone determined to bypass the rule can just write a disable comment.
 *
 * oxlint has no `no-restricted-syntax`; `formbricks/restricted-syntax`
 * (packages/config-oxlint/plugins/formbricks.mjs) takes the same ESLint selector options.
 */
const PROCESS_ENV_MESSAGE =
  "Read environment variables through the validated env module: `@/lib/env` (or the derived constants in `@/lib/constants`) on the server, `@/lib/env-client` in client components. Direct `process.env` access skips schema validation, so a missing or mistyped variable fails at use-time instead of at boot. Bootstrap, config, script and test files are exempt — see apps/web/oxlint.config.ts.";

// Injected by Next.js itself rather than by a deployment, so there is nothing for the schema to
// validate and no way for them to go missing at runtime. `NODE_ENV` is deliberately NOT here: it
// is part of the schema, and server code should read it via `@/lib/constants`.
const FRAMEWORK_INJECTED_ENV_VARS = "^(NEXT_RUNTIME|NEXT_PHASE)$";

// Imports served code may not make; see the override that applies them.
const SERVED_CODE_RESTRICTED_IMPORTS = [
  nextCacheRestriction,
  {
    name: "@formbricks/api-v3-schemas/testing",
    message: "Test-only entry point; import the generated schemas from @formbricks/api-v3-schemas.",
  },
];

// The contact directory save is internal to the directory service (ENG-7746): everything else changes
// a directory through its wrappers.
const DIRECTORY_SAVE_IMPORT_RESTRICTION = {
  group: ["**/directory-save"],
  message:
    "Internal to the contact directory service: use updateContactDirectory, linkWorkspaceToContactDirectory or unlinkWorkspaceFromContactDirectory.",
};

/*
 * Enterprise Edition code under `modules/ee` is separately licensed (`modules/ee/LICENSE`). OSS code
 * under `modules/api` may reach it only through `modules/ee/license-check`, the sanctioned entitlement
 * boundary (ENG-2295, ENG-2577). Shared logic without an entitlement check lives in OSS `lib/` and the
 * EE side imports it; EE feature endpoints live under `modules/ee`. Enforced for `modules/api/**` by
 * `scripts/ee-import-boundary-lint.test.ts`; other OSS paths still carry legacy direct imports.
 */
const EE_IMPORT_RESTRICTION = {
  // The first two entries allow the boundary itself; the traversal entries catch a path that
  // names `ee/license-check` but walks back out of it with `..` before resolving.
  group: [
    "**/ee/**",
    "!**/ee/license-check/**",
    "!**/ee/license-check",
    "**/ee/**/../**",
    "**/ee/license-check/..**",
  ],
  message:
    "Enterprise Edition code is separately licensed. Import it from `@/modules/ee/license-check/...` (the sanctioned boundary), or move shared logic to OSS `lib/` and let the EE side import it.",
};

const PROCESS_ENV_ACCESS = '[object.object.name="process"][object.property.name="env"]';

const noDirectProcessEnv = [
  // `process.env.SOME_VAR`
  {
    selector: `MemberExpression${PROCESS_ENV_ACCESS}[computed=false]:not([property.name=/${FRAMEWORK_INJECTED_ENV_VARS}/])`,
    message: PROCESS_ENV_MESSAGE,
  },
  // `process.env["SOME_VAR"]` and `process.env[someKey]`
  {
    selector: `MemberExpression${PROCESS_ENV_ACCESS}[computed=true]`,
    message: PROCESS_ENV_MESSAGE,
  },
  // Bare `process.env` — spreading it, destructuring it, or aliasing it would otherwise slip past
  // the two selectors above. The `:not()` skips the inner node of a `process.env.X` access so
  // those are reported once, by the matching selector above.
  {
    selector:
      'MemberExpression[object.name="process"][property.name="env"]:not(MemberExpression > MemberExpression)',
    message: PROCESS_ENV_MESSAGE,
  },
  // Any computed access on `process` — `process["env"]`, process[`env`], `process[key]`. The
  // selectors above all key off `env` being an identifier, so a string or template key would
  // otherwise bypass the rule entirely. Computed access on `process` has no legitimate use in
  // application code, so flagging all of it costs nothing and leaves no spelling uncovered.
  {
    selector: 'MemberExpression[object.name="process"][computed=true]',
    message: PROCESS_ENV_MESSAGE,
  },
];

/*
 * Feature code composes the shared components in `modules/ui/components`; a raw control there is a second
 * implementation of one. The rule has a backlog (193 elements in 142 files when it landed), so it rides
 * the staged-lines mechanism (packages/config-oxlint/sonar-parity.mjs): the pre-commit hook fails a new
 * raw control, and the whole-repo lint leaves the rule out.
 *
 * A file that has to hold a raw control goes into RAW_CONTROL_FILES with its reason. An inline disable
 * comment does not work here: the whole-repo lint, where the rule is off, reports it as unused.
 */
const RAW_CONTROL_FILES: string[] = [
  // Rendered into survey emails (modules/email/components/preview-email-template.tsx), where Gmail needs a
  // table layout with inline styles, not the app's Tailwind-classed Table.
  "modules/analysis/components/RatingSmiley/index.tsx",
  // The Upload translations button opens a hidden file picker: no shared component is a button that opens
  // a file dialog (`FileInput` uploads to storage, `FileDropZone` is a drop target only).
  "modules/survey/multi-language-surveys/components/translations-workbook-actions.tsx",
];

const SHARED_UI_COMPONENTS = {
  button: "`Button` (@/modules/ui/components/button)",
  input: "`Input`, `Checkbox`, `RadioGroup`, `Switch` or `FileInput` (@/modules/ui/components/<name>)",
  select: "`Select` (@/modules/ui/components/select)",
  textarea: "`Textarea` (@/modules/ui/components/textarea)",
  table:
    "`Table` (@/modules/ui/components/table), `SettingsTable` (@/modules/ui/components/settings-table) or `ListTable` (@/modules/ui/components/table-toolbar)",
  dialog: "`Dialog` (@/modules/ui/components/dialog)",
};

/*
 * The lines of docs/agents/ui-components.md "Rules" that one file can show (formbricks/ui-rules): dialog
 * footer buttons, destructive only on a dialog's confirm, tooltips on icon-only buttons, toast actions.
 * The shared components, which draw these on purpose, and stories and tests are outside it. A file that
 * departs from a rule for a reason the guide names goes into UI_RULE_EXCEPTIONS with that reason.
 */
const UI_RULE_EXCEPTIONS: string[] = [];

const uiRules = () => [
  {
    files: ["app/**/*.{ts,tsx}", "modules/**/*.{ts,tsx}"],
    excludeFiles: [
      "modules/ui/**",
      "modules/email/**",
      "app/api/**",
      "**/stories.tsx",
      ...TEST_FILES,
      ...UI_RULE_EXCEPTIONS,
    ],
    rules: { "formbricks/ui-rules": "error" as const },
  },
];

const sharedUiControl = () => {
  const severity = stagedSeverity();
  if (severity === "off") return [];
  // Typed as a tuple: an inferred array has no severity at a fixed position.
  const options: [typeof severity, { components: Record<string, string>; guide: string }] = [
    severity,
    {
      components: SHARED_UI_COMPONENTS,
      guide: "docs/agents/ui-components.md maps each need to its component.",
    },
  ];
  return [
    {
      files: ["app/**/*.tsx", "modules/**/*.tsx"],
      // The shared components themselves, and emails and API routes (Open Graph images), which render
      // to HTML outside the app.
      excludeFiles: [
        "modules/ui/**",
        "modules/email/**",
        "app/api/**",
        "**/stories.tsx",
        ...TEST_FILES,
        ...RAW_CONTROL_FILES,
      ],
      rules: {
        "formbricks/shared-ui-control": options,
      },
    },
  ];
};

// Files that legitimately read process.env: the env modules themselves, everything that runs
// before (or outside) the Next.js runtime the module is built for, and tests, which set up the
// environment they exercise.
const PROCESS_ENV_EXEMPT_FILES = [
  "lib/env.ts",
  "lib/env/runtime-values.ts",
  "lib/env/server-schema.ts",
  "next.config.mjs",
  "instrumentation.ts",
  "instrumentation-*.ts",
  "sentry.*.config.ts",
  "scripts/**",
  "integration/**",
  "*.config.{ts,mts,mjs}",
  "**/*.test.{ts,tsx}",
  "**/__mocks__/**",
];

export default defineConfig(
  denyWarnings(
    compose(
      // carried over from the legacy .eslintignore / ignorePatterns, plus eslint-config-next's own
      {
        ignorePatterns: [
          ".next/**",
          "public/**",
          "playwright/**",
          "vendor/**",
          "out/**",
          "build/**",
          "next-env.d.ts",
        ],
      },
      next,
      {
        jsPlugins: [jsPlugins.formbricks],
        rules: {
          // runtime-only env read in integration/gen-boolean-client.mjs; hashing it in turbo.json is tracked separately (ENG-1682)
          "turbo/no-undeclared-env-vars": ["error", { allowList: ["PATH"] }],
          // Backlog: an `expect` in a `catch` or an `if` can be skipped. Every other workspace enforces
          // it; apps/web turns it on path by path (ENG-7405).
          "vitest/no-conditional-expect": "off", // 902
          /*
           * React Compiler-era react-hooks rules (ENG-2366), implemented natively by oxlint under
           * `react/`. Each carries the strongest severity its remaining violation count allows, on the
           * same per-rule ratchet as the typescript-eslint baseline (ENG-2264).
           *
           * Note the app does NOT run the React Compiler (there is no `reactCompiler` in
           * next.config.mjs and no babel plugin), which is what splits these two groups apart.
           */

          // Real bug classes in plain React, so worth enforcing whether or not the compiler is on.
          // At zero and enforced: `purity`, `refs` and `use-memo` come from flat.recommended and are
          // deliberately not listed here — nothing to opt out of.
          "react/error-boundaries": "error",
          "react/preserve-manual-memoization": "error",
          // Mutating `useState` values, props or hook arguments (ENG-3071).
          "react/immutability": "error",
          // State an effect sets synchronously: derive it during render, initialise it, or set it in
          // the event that caused it (ENG-3072). A subscription that syncs an external value
          // carries an inline disable with its reason.
          "react/set-state-in-effect": "error",

          // Off (ENG-7401). It reports a component the React Compiler would skip, and the app does not
          // run the compiler, so it flags no defect here. Its 28 sites are react-hook-form's `watch()`
          // and TanStack Table's `useReactTable`, both used on purpose. A disable comment at each site
          // would carry the same reason 28 times. Turn it back on with the compiler.
          "react/incompatible-library": "off",

          // On in every other workspace. apps/web's source turns it on in an override below (ENG-7868); its
          // tests keep it off until ENG-7869.
          "eslint/no-shadow": "off",

          // On in every other workspace, and in apps/web outside `modules/` through an override below
          // (ENG-7872). `modules/` keeps it off until ENG-7871 fixes its sites.
          "typescript/consistent-return": "off",

          // The main guard against stale closures. Upstream ships it at "warn"; it is at zero here, so
          // it fails lint (ENG-7329). A deliberate omission carries an inline disable with its reason.
          "react/exhaustive-deps": "error",

          /*
           * jsx-a11y's recommended set, which the `next` tier turns on at "error". Four of its rules
           * reach zero only through five inline disables, each on a site that already carries a NOSONAR
           * for the same deliberate pattern (a `Trans` link whose text is injected, a stopPropagation
           * wrapper, a focusable scroll region). `no-autofocus` is at the tier's "error" too: a dialog or
           * popover that opens on a field focuses it through Radix's `onOpenAutoFocus`
           * (`modules/ui/lib/focus-on-open.ts`); its inline disables are widgets whose focus follows the
           * user's click (a date picker's day grid, a menu's search field, an inline editor).
           */
          // Not in the recommended set. Added because Sonar (S6819) reported a `role="presentation"`
          // only after push. Where the native element cannot hold the content or layout (`<output>`
          // takes phrasing content only, a clickable `<tr>` cannot be a `<button>`), an inline disable
          // says so.
          "jsx-a11y/prefer-tag-over-role": "error",
        },
        overrides: [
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
              // 394 when counted, nearly all in tests. Source files (ENG-7873), tests under modules/
              // (ENG-7874) and tests outside modules/ and app/api/ (ENG-7875) enforce it in the overrides
              // below; modules/ee/ tests are ENG-8011, app/api/ tests ENG-8012.
              "typescript/no-unsafe-return": "off",
              // 226.
              "typescript/no-unsafe-argument": "off",
              // Off in tests, which hold about 1,070 async mocks; source files enforce it in the override
              // below.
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
            files: [
              "{app,lib,lingodotdev,scripts}/**/*.{ts,tsx,mts,cts}",
              "./instrumentation*.ts",
              "./proxy.ts",
            ],
            excludeFiles: SONAR_PARITY_TYPED_EXCLUDES,
            rules: { "typescript/prefer-nullish-coalescing": "error" },
          },
          {
            // Returning an `any` from a typed signature hides a wrong shape from every caller (ENG-7873).
            // Tests are enforced separately as each group reaches zero.
            files: ["**/*.{ts,tsx,mts,cts}"],
            excludeFiles: [...TEST_FILES, "**/playwright/**"],
            rules: { "typescript/no-unsafe-return": "error" },
          },
          {
            // An `async` function that neither awaits nor returns a promise wraps a plain value in one for
            // no reason. A stub whose signature requires a promise returns `Promise.resolve(…)`. A hook or
            // handler a library types as async, or a guard that blocks by rejecting, keeps `async` with an
            // inline disable that says so. Tests and `integration/` keep their async mocks.
            files: ["**/*.{ts,tsx,mts,cts}"],
            excludeFiles: [...TEST_FILES, "**/playwright/**", "integration/**"],
            rules: { "typescript/require-await": "error" },
          },
          {
            // Tests under modules/ are at zero too (ENG-7874). modules/ee/** still has a backlog
            // (ENG-8011).
            files: TEST_FILES.map((glob) => `modules/${glob}`),
            excludeFiles: ["modules/ee/**"],
            rules: { "typescript/no-unsafe-return": "error" },
          },
          {
            // The same rule for tests outside `modules/` (ENG-7875). `app/api/` is ENG-8012.
            files: TEST_FILES,
            excludeFiles: ["modules/**", "app/api/**", "**/playwright/**"],
            rules: { "typescript/no-unsafe-return": "error" },
          },
          {
            // A function that returns a value on one path and nothing on another (ENG-7872). `modules/`
            // still has a backlog (ENG-7871); once it reaches zero, drop this override and the "off" above.
            files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
            excludeFiles: ["modules/**"],
            rules: { "typescript/consistent-return": "error" },
          },
          {
            // A shadowed name makes a closure read a different variable than it appears to (ENG-7868).
            // Tests still have a backlog (ENG-7869), so they keep the "off" set for apps/web above. The
            // Playwright specs are in ignorePatterns above anyway.
            files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
            excludeFiles: [...TEST_FILES, "**/playwright/**"],
            rules: { "eslint/no-shadow": "error" },
          },
          {
            // An `expect` in a `catch` or an `if` can be skipped, so the test passes without asserting
            // anything (ENG-7405). On for every test outside modules/ (ENG-7984, ENG-7985, ENG-7986), except
            // six tests directly in app/api/v3/surveys/ that still have 195 sites (ENG-8249). The rest of
            // modules/ is ENG-7987 to ENG-7989 and ENG-7992.
            files: TEST_FILES,
            excludeFiles: [
              "modules/**",
              "app/api/v3/surveys/{parse-v3-surveys-list-query,prepare,reference-validation,schemas,serializers,targeting}.test.ts",
            ],
            rules: { "vitest/no-conditional-expect": "error" },
          },
          {
            // The same rule for the tests in modules/auth and modules/brand-kits (ENG-7986).
            files: TEST_FILES.map((pattern) => `modules/{auth,brand-kits}/${pattern}`),
            rules: { "vitest/no-conditional-expect": "error" },
          },
          {
            // `expect(mock.fn).toHaveBeenCalled()` passes a method unbound by design. typescript-eslint
            // points tests at the jest/vitest-aware variant, which oxlint does not implement.
            files: ["**/*.test.{ts,tsx}", "**/__mocks__/**", "vitestSetup.ts", "**/test-utils.ts"],
            rules: { "typescript/unbound-method": "off" },
          },
          {
            // Runs by hand through tsx against a disposable Redis, never as a Turbo task, so its env reads
            // are not build inputs. ESLint scoped this with an inline config comment, which oxlint does
            // not read.
            files: ["scripts/verify-redis-tls.mjs"],
            rules: {
              "turbo/no-undeclared-env-vars": [
                "error",
                {
                  allowList: [
                    "OPENSSL_BIN",
                    "REDIS_SERVER_BIN",
                    "REDIS_TLS_TEST_URL",
                    "NODE_TLS_REJECT_UNAUTHORIZED",
                  ],
                },
              ],
            },
          },
          ...sharedUiControl(),
          ...uiRules(),
          {
            files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
            excludeFiles: PROCESS_ENV_EXEMPT_FILES,
            rules: { "formbricks/restricted-syntax": ["error", ...noDirectProcessEnv] },
          },
          {
            // The contract-test helpers read the OpenAPI bundle from disk with js-yaml. Tests only — served
            // code takes the generated schemas from the package root.
            files: ["**/*.{ts,tsx,mts,mjs,js}"],
            excludeFiles: ["**/*.test.{ts,tsx}", "**/__mocks__/**", "integration/**", "scripts/**"],
            rules: {
              "no-restricted-imports": [
                "error",
                { paths: SERVED_CODE_RESTRICTED_IMPORTS, patterns: [prismaClientRestriction] },
              ],
            },
          },
          {
            // The contact directory save is internal to the directory service (ENG-7746): everything
            // else changes a directory through its wrappers. The same rule as above, since a later
            // override replaces an earlier one's options, plus the module.
            files: ["**/*.{ts,tsx,mts,mjs,js}"],
            excludeFiles: [
              "**/*.test.{ts,tsx}",
              "**/__mocks__/**",
              "integration/**",
              "scripts/**",
              "modules/ee/contacts/directories/lib/**",
            ],
            rules: {
              "no-restricted-imports": [
                "error",
                {
                  paths: SERVED_CODE_RESTRICTED_IMPORTS,
                  patterns: [prismaClientRestriction, DIRECTORY_SAVE_IMPORT_RESTRICTION],
                },
              ],
            },
          },
          {
            // The Enterprise Edition import boundary for the API modules (ENG-2577). A later override
            // replaces an earlier one's options, so it repeats the served-code paths, the Prisma
            // client ban and the directory-save pattern. Tests mock EE modules directly; build-only OpenAPI assembly lives
            // in `scripts/openapi/`.
            files: ["modules/api/**"],
            excludeFiles: [...TEST_FILES],
            rules: {
              "no-restricted-imports": [
                "error",
                {
                  paths: SERVED_CODE_RESTRICTED_IMPORTS,
                  patterns: [
                    prismaClientRestriction,
                    DIRECTORY_SAVE_IMPORT_RESTRICTION,
                    EE_IMPORT_RESTRICTION,
                  ],
                },
              ],
            },
          },
        ],
      }
    )
  )
);
