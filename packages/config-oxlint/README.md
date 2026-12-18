# `@formbricks/config-oxlint`

Shared [oxlint](https://oxc.rs/docs/guide/usage/linter) config tiers for the Formbricks monorepo. oxlint
lints the whole repo in one run from the root (`pnpm lint:code`); each package/app that lints has a small
`oxlint.config.ts` that composes exactly one tier, and oxlint checks every file against its nearest config.

| Export                       | Contents                                                                                                                         | Used by                                                                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `./base`                     | `compose()`, turbo env-var checks, the `test`-over-`it` convention, unused-vars `_`-prefix options, common ignores, Sonar parity | (composed by the tiers below)                                                                                                                                                   |
| `./library`                  | eslint recommended + typescript-eslint `recommendedTypeChecked` (type-aware) + `no-unnecessary-condition`, node globals          | ai, api-v3-schemas, cache, creatives, database, i18n-utils, jobs, js-core, logger, redis-config, sdk-core, storage, types, vite-plugins, web-shell, workflows, deployment-check |
| `./library` `untypedLibrary` | the library tier without type information: eslint recommended + typescript-eslint `recommended`                                  | root `scripts/`, `.github/`, config-oxlint, config-prettier (`scripts/oxlint.config.ts`)                                                                                        |
| `./react`                    | library baseline + react / react-hooks / jsx-a11y recommended, browser globals                                                   | survey-ui, storybook                                                                                                                                                            |
| `./react-hooks`              | lite tier: react-hooks + jsx-a11y recommended, no full react/TS rule sets — move consumers to `./react` when ready               | email, surveys                                                                                                                                                                  |
| `./next`                     | `eslint-config-next`'s rules + eslint recommended + typescript-eslint `recommendedTypeChecked` (type-aware)                      | apps/web                                                                                                                                                                        |
| `./csp-safe`                 | `formbricks/restricted-syntax` selectors for markup-parsing APIs in code that runs on customer pages                             | creatives, js-core, sdk-core, survey-ui, surveys, web-shell                                                                                                                     |
| `./testing`                  | `lintFixtures()`: lints snippets at virtual paths through a workspace's real config, for config regression tests                 | `scripts/*-lint.test.ts`, `apps/web/lib/env-access.test.ts`                                                                                                                     |

Usage in a package:

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { denyWarnings } from "@formbricks/config-oxlint/base";
import library from "@formbricks/config-oxlint/library";

export default defineConfig(denyWarnings(library));
```

Local rules compose after the tier: `defineConfig(denyWarnings(compose(library, { rules: {…}, overrides: […] })))`.

Every workspace config wraps its export in `denyWarnings`, which raises each `warn` to `error`, so a
warning fails `pnpm lint:code` and CI (ENG-7401). A rule is either on at `error` or `off`. The one
exception is the staged-lines Sonar-parity rules (below), which the pre-commit hook runs as warnings.
`scripts/deny-warnings-lint.test.ts` fails when a workspace config resolves any other rule to `warn`.

Notes:

- **Rule sets.** `presets.mjs` holds the upstream ESLint presets the repo used (`@eslint/js`,
  typescript-eslint, eslint-plugin-react, react-hooks, jsx-a11y, eslint-config-next) as rule maps.
  Change a severity in the tier that applies a preset, not in `presets.mjs`. On top of them, `base.mjs`
  runs oxlint's `correctness` and `suspicious` categories at `error` in every tier; a rule a tier lists
  keeps the tier's setting. The category rules that clash with repo conventions or still have a backlog
  are `off` in `base.mjs`, each with its count and reason (ENG-7329).
- **JS plugins** run the ESLint plugins oxlint does not implement natively, through its ESLint-compatible
  plugin API: `eslint-plugin-turbo`, `eslint-plugin-sonarjs` and `eslint-plugin-unicorn` (as `unicorn-js`,
  Sonar parity only) and `eslint-plugin-storybook` (apps/storybook). `plugins/formbricks.mjs` is the
  repo's own: oxlint has no `no-restricted-syntax`, so `formbricks/restricted-syntax` takes the same
  selector options; `formbricks/no-inline-lint-config` (on in every tier) fails on ESLint's inline
  config comments (`/* eslint <rule>: … */`, `/* eslint-env */`, `/* global */`, `/* exported */`), which
  oxlint ignores; and `formbricks/prefer-read-only-props` (the `next` and `react` tiers) ports
  eslint-plugin-react's rule without its autofix, which wrote `readonly` members instead of the
  `Readonly<Props>` wrapper.
  Three more run in every tier (ENG-7450). `formbricks/no-loose-schema` (ENG-7127) fails a zod schema
  that keeps unknown keys where it is declared (`.catchall()` only on a zod chain), outside the files in
  `LOOSE_SCHEMA_ALLOWLIST` (`base.mjs`), each listed with the reason its schemas never reach a Prisma
  write's `data` as columns or relations (a shared types file disables it on the one schema instead,
  with the reason). `formbricks/no-request-regexp` (ENG-7109) follows request input inside one file,
  through variables, closures and into the parameters of the file's own functions, to `new RegExp`,
  `RegExp()`, `globalThis.RegExp`, or a one-argument `.match`, `.matchAll` or `.search`; a pattern
  loaded from storage is not a source. A safe line disables it with its reason.
  `formbricks/no-tsx-unit-test` fails a `*.test.tsx`/`*.spec.tsx` (or `.jsx`) file (CODING_STANDARDS.md,
  Testing Guidelines), except those in `TSX_UNIT_TEST_ALLOWLIST` (`base.mjs`) and a `packages/surveys`
  test that imports `__fixtures__/rendered-survey`. Both allowlists only shrink.
  JS plugins are slower than native rules. eslint-plugin-react, the slowest, was dropped (ENG-7401): its
  `prop-types` is left to TypeScript, and its `no-deprecated` to React 19's types and `react/no-unsafe`
  with `checkAliases`.
- **Type-aware rules** run through `oxlint-tsgolint` (TypeScript 7) when oxlint gets `--type-aware`, which
  `pnpm lint:code` and the pre-commit hook pass. Every linted `.ts`/`.tsx` file must belong to its
  package's tsconfig, and the tsconfig must be valid for TypeScript 7 (no `baseUrl`, no
  `moduleResolution: node10`, explicit `types` for ambient `@types/*`). Plain `.js`/`.cjs`/`.mjs` files get
  the type-aware rules switched off, and `*.config.*` / declaration files are ignored. apps/web runs them
  too; the ones with a backlog left are `off` in `apps/web/oxlint.config.ts`, each with its count
  (ENG-7329).
- The React Compiler-era react-hooks rules are implemented natively by oxlint under `react/`, at the
  preset's severity in the `react` and `react-hooks` tiers. `apps/web/oxlint.config.ts` sets them
  separately for the `next` tier, where `incompatible-library` is `off`: the compiler skips a component that
  calls `useReactTable`, or `watch` from its own `useForm`, and those sites are used on purpose. It caches
  every other read of those objects: `getValues()` during render, and `form.watch()` or `table.get*()` in a
  child that receives them. Read form values there with `useWatch`, and start a table child with the
  `"use no memo"` directive.
- `sonar-parity.mjs` mirrors the SonarCloud rules that surfaced issues on PRs after local lint passed
  (`sonarjs/cognitive-complexity` at 15, `regex-complexity` at 20, `max-switch-cases` at 30, `no-nested-functions`,
  `no-nested-conditional`, `no-nested-template-literals`, `prefer-string-raw`, `prefer-optional-chain`,
  `no-deprecated`, `prefer-nullish-coalescing`, and `vitest/prefer-to-have-length` for tests). They are
  all errors in `pnpm lint` and CI, except `prefer-nullish-coalescing` in apps/web, which is `off` there
  with its backlog count (ENG-7882) only in `modules/survey`, the one directory not at zero yet
  (ENG-7970, ENG-7976, ENG-7977). A consumer turning a typed rule on for a subtree reuses `SONAR_PARITY_TYPED_EXCLUDES`. An
  exception takes an inline disable with its reason, or, for an applied data migration, a per-file
  override in `packages/database/oxlint.config.ts`. A rule added with a backlog can start in
  `stagedLinesRules`: `scripts/lint-staged-oxlint.mjs` then fails the commit on it only inside the
  staged lines (`STAGED_LINES_RULE_IDS`), as Sonar judges a PR's new code. A backlog rule
  for one workspace's folders is listed in `WORKSPACE_STAGED_LINES_RULE_IDS` and turned on in that
  workspace's config at `stagedSeverity()`, as `formbricks/shared-ui-control` is in `apps/web`. A disable
  comment for a staged-lines rule is reported as unused by `pnpm lint`, where the rule is off; exempt the
  file in the config instead.
  Every rule except the vitest one skips test files, as Sonar does. The type-aware ones
  join only the tiers that compose `sonarParityTyped()` (library, react, react-hooks, next).
  `jsx-a11y/no-aria-hidden-on-focusable` and `formbricks/svg-accessible-name` (`a11yParity`) are errors
  in every tier that loads jsx-a11y. Use `aria-hidden="true"` for decorative inline `<svg>` elements.
  Give meaningful SVGs an accessible name with `aria-label`, `aria-labelledby` or a nonempty `<title>`
  child. The rule also accepts a props spread that can supply these attributes (S1077).
- Stale disable directives are errors repo-wide (`reportUnusedDisableDirectives` in the root
  `oxlint.config.ts`). oxlint honours `eslint-disable` comments as well as its own `oxlint-disable`.
- `jsx-a11y` runs at its recommended (error) severity in both the `react` and `react-hooks` tiers, so
  `packages/surveys` — the renderer respondents actually see — has the same static a11y floor as the
  `survey-ui` components it renders, instead of resting solely on the axe gate in
  `apps/web/playwright/survey-accessibility.spec.ts`.
