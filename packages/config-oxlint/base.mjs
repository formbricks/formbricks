import { compose, jsPlugins, raiseWarnings } from "./compose.mjs";
import { STAGED_LINES_RULE_IDS, sonarParity } from "./sonar-parity.mjs";

/*
 * Shared plumbing for every Formbricks oxlint config:
 * - Turborepo env-var checks
 * - the repo-wide `test` over `it` convention
 * - the Sonar-parity rules, cognitive complexity included, as errors (see sonar-parity.mjs)
 * - common ignores and file globs
 *
 * This file intentionally carries no opinionated rule set: the exported tiers
 * (library/react/react-hooks/next) decide how strict each package class is.
 *
 * Prettier owns formatting. oxlint enables no stylistic rule unless a config asks for it, so
 * nothing here replaces `eslint-config-prettier`.
 */

export { compose, jsPlugins } from "./compose.mjs";

/*
 * Every workspace config wraps its export in this, so a warning fails lint like an error (ENG-7401).
 * The staged-lines Sonar-parity rules are the exception: the pre-commit hook turns them on as
 * warnings and fails a commit on one only inside the lines it stages (sonar-parity.mjs).
 */
export const denyWarnings = (config) => raiseWarnings(config, { except: STAGED_LINES_RULE_IDS });

export const TYPESCRIPT_FILES = ["**/*.{ts,tsx,mts,cts}"];
export const PLAIN_JS_FILES = ["**/*.{js,cjs,mjs}"];

// Standard monorepo convention: a leading underscore marks intentionally unused
// variables/args (the legacy Vercel style guide allowed the same).
export const unusedVarsOptions = {
  args: "all",
  argsIgnorePattern: "^_",
  varsIgnorePattern: "^_",
  caughtErrorsIgnorePattern: "^_",
  destructuredArrayIgnorePattern: "^_",
  // typescript-eslint's version reports a value only used in a type position (`typeof x`); oxlint's
  // matches that only with this option.
  reportVarsOnlyUsedAsTypes: true,
};

/*
 * React settings for oxlint's native react rules. oxlint takes no
 * `"detect"`, so the version is the pnpm catalog's `react` major.minor; bump it with the catalog.
 */
export const reactSettings = { react: { version: "19.2" } };

export const commonIgnores = {
  // `.local/` is the repo-sanctioned scratch dir (root .gitignore); its files sit outside
  // every tsconfig, so type-aware linting would hard-error on them.
  ignorePatterns: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "**/.turbo/**", "**/.local/**"],
};

/*
 * oxlint's `correctness` and `suspicious` categories run at "error" in every tier. A rule a tier lists
 * keeps the tier's setting; these are the category rules that are off wherever no tier turns them on.
 * The counts are the repo-wide violations when the categories were turned on (ENG-7329); a backlog
 * rule is turned on when its count reaches zero.
 */
const categoryRulesOff = {
  rules: {
    // Clash with the repo's conventions.
    // The automatic JSX runtime needs no `React` in scope (666).
    "react/react-in-jsx-scope": "off",
    // Side-effect imports are intended: stylesheets, `server-only`, Prism grammars (565).
    "import/no-unassigned-import": "off",
    // Prisma (`_count`, `_all`), Node (`__dirname`) and the repo's own internal markers (`__loaded`,
    // `__recallItem`) name things with a leading underscore (148).
    "eslint/no-underscore-dangle": "off",
    // Libraries export the same value as default and named: `import toast from "react-hot-toast"`,
    // `fc.property` from fast-check (177 + 49).
    "import/no-named-as-default": "off",
    "import/no-named-as-default-member": "off",
    // `NonNullable<unknown>` spells "any non-nullish value" on purpose, as `{}` is banned (7).
    "typescript/no-generated-empty-object-type": "off",
    // `new URL(value)` inside a `try` is how the repo validates a URL (6).
    "eslint/no-new": "off",

    // Backlogs (ENG-7329).
    "typescript/no-unsafe-type-assertion": "off", // 7,059
    "vitest/require-mock-type-parameters": "off", // 6,910
    "typescript/no-unsafe-enum-assignment": "off", // 86
    // Removing a template or a `=== true` trusts the static type at runtime boundaries, so each
    // site needs a look rather than the autofix (27, 22).
    "typescript/no-unnecessary-template-expression": "off",
    "typescript/no-unnecessary-boolean-literal-compare": "off",
    "typescript/no-unnecessary-type-parameters": "off", // 29
  },
};

/*
 * Files whose zod schemas keep unknown keys (`formbricks/no-loose-schema`, ENG-7127), each with the
 * reason its open schemas never reach a Prisma write's data. Only files whose every schema qualifies go
 * here; in a shared types file, the one schema carries a disable comment with its reason instead, so a
 * new open schema beside it still fails. The list only shrinks.
 */
export const LOOSE_SCHEMA_ALLOWLIST = {
  "apps/web/app/api/v3/lib/bounded-parse.refusals-and-intersections.test.ts":
    "Test fixtures for the bounded parser; no write.",
  "apps/web/modules/mcp/tools/output-schemas.ts":
    "MCP tool output schemas: describe what a tool returns, never parse input.",
  "apps/web/modules/mcp/tools/survey-output-schemas.ts":
    "MCP tool output schemas: describe what a tool returns, never parse input.",
  "apps/web/modules/mcp/tools/tag-output-schemas.ts":
    "MCP tool output schemas: describe what a tool returns, never parse input.",
  "packages/workflows/src/handlers/run-detail.ts":
    "Reads stored run logs for display and picks named fields.",
};

/*
 * The `.tsx` unit tests that predate `formbricks/no-tsx-unit-test` (CODING_STANDARDS.md, Testing
 * Guidelines), by repo-relative path. Remove an entry when its test goes; don't add one.
 */
export const TSX_UNIT_TEST_ALLOWLIST = [
  "apps/web/modules/auth/hooks/use-sign-out.test.tsx",
  "apps/web/modules/ee/analysis/charts/components/embedded-field-rename-button.test.tsx",
  "packages/surveys/src/components/general/survey.test.tsx",
  "packages/surveys/src/lib/use-focus-trap.test.tsx",
];

/*
 * Test helpers that assert, so `vitest/expect-expect` counts a call to one as the test's assertion. A
 * new helper either goes here or asserts with `expect` inside the test.
 */
const ASSERTION_HELPERS = [
  "expectAccepted",
  "expectApiError",
  "expectCap",
  "expectCsvValidationError",
  "expectDeniedWithReason",
  "expectDocumentLane",
  "expectElementIssue",
  "expectExactlyAdmitted",
  "expectFollowUpsOnce",
  "expectIssue",
  "expectIssues",
  "expectMissingSecretsError",
  "expectNestingRefused",
  "expectNoDrift",
  "expectNoSegmentWrite",
  "expectNotEntitled",
  "expectNotPermitted",
  "expectNothingWritten",
  "expectOnlyIssue",
  "expectRefusal",
  "expectRefused",
  "expectRefusedBeforeAuthorization",
  "expectRefusedBeforeSigning",
  "expectRefusedWith",
  "expectRejected",
  "expectSanitized",
  "expectSingleJsonFailure",
  "expectStartedOnce",
  "expectSurveyGone",
  "expectTooLarge",
  "expectUnauthenticated",
  "expectUnprovenRejection",
  "expectUnreadable",
  "expectUnsupported",
  "expectWordForWord",
];

/*
 * Turbo checks + test conventions + oxlint's correctness and suspicious categories + Sonar parity.
 * Every tier composes this first.
 */
/*
 * `@prisma/client` and `.prisma/client` are off limits outside `packages/database`. Every
 * `instanceof Prisma.PrismaClientKnownRequestError` guard (`@formbricks/database/errors`) is only sound
 * while the whole monorepo shares the one error class that `@formbricks/database/prisma` re-exports: a
 * stray import resolves a second copy, and every guard then answers `false` for errors the real client
 * threw (the duplicate-client `instanceof` hazard, prisma/prisma#17945).
 *
 * `no-restricted-imports` options are replaced, not merged, by a later override of the same rule, so
 * every override that sets the rule has to carry this pattern too.
 */
export const prismaClientRestriction = {
  group: ["@prisma/client", "@prisma/client/**", ".prisma/client", ".prisma/client/**"],
  message:
    "Import Prisma from @formbricks/database/prisma (client, types, errors) so the whole monorepo shares one error class; the guards in @formbricks/database/errors rely on it.",
};

export const base = compose(
  commonIgnores,
  {
    categories: { correctness: "error", suspicious: "error" },
    plugins: ["vitest"],
    jsPlugins: [jsPlugins.turbo, jsPlugins.formbricks],
    rules: {
      // A control's visible text can sit inside layout wrappers (e.g. the email preview's table cells).
      "jsx-a11y/control-has-associated-label": ["error", { depth: 4 }],
      // eslint-config-turbo: every env var a task reads must be declared in turbo.json.
      "turbo/no-undeclared-env-vars": "error",
      // oxlint ignores ESLint's inline config comments; configuration belongs in oxlint.config.ts.
      "formbricks/no-inline-lint-config": "error",
      // The November 2026 vulnerability classes (ENG-7450). A zod schema that keeps unknown keys
      // (ENG-7127), outside the files in LOOSE_SCHEMA_ALLOWLIST.
      "formbricks/no-loose-schema": ["error", { allow: Object.keys(LOOSE_SCHEMA_ALLOWLIST) }],
      // A regex compiled from request input in the same file (ENG-7109's class); a pattern loaded from
      // storage is not a source and stays a review check. A safe line disables it with its reason:
      //   // oxlint-disable-next-line formbricks/no-request-regexp -- <reason>
      "formbricks/no-request-regexp": "error",
      // CODING_STANDARDS.md, Testing Guidelines: no component or UI unit tests in `.tsx`.
      "formbricks/no-tsx-unit-test": [
        "error",
        {
          allow: TSX_UNIT_TEST_ALLOWLIST,
          // The rendered survey's DOM contract (CODING_STANDARDS.md, Testing Guidelines).
          renderedSurvey: { directory: "packages/surveys/", fixture: "__fixtures__/rendered-survey" },
        },
      ],
      "vitest/consistent-test-it": ["error", { fn: "test", withinDescribe: "test" }],
      // The correctness category's no-unused-vars, with the repo's leading-underscore convention.
      "no-unused-vars": ["error", unusedVarsOptions],
      // Vitest's `expect` takes a failure message as its second argument.
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      // A test may assert through a helper the rule cannot see into. They are listed by name: a
      // pattern like `expect*` would also pass a test that only calls a builder such as `expectedQuery`.
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "expectTypeOf", "assert", "assertType", ...ASSERTION_HELPERS] },
      ],
      // A table-driven or wrapped test takes its title from a variable, which the rule cannot type.
      "vitest/valid-title": ["error", { allowArguments: true }],
      "no-restricted-imports": ["error", { patterns: [prismaClientRestriction] }],
    },
  },
  categoryRulesOff,
  sonarParity()
);
