import { configDefaults, defineConfig } from "vitest/config";
import { FIXTURE_DIR_EXCLUDE } from "@formbricks/config-oxlint/fixture-dirs";

// Tests for repo-level scripts that belong to no workspace (scripts/, .github/actions/). The
// `//#test:root` Turbo task runs them as part of `pnpm test`.
//
// Deliberately not named `vitest.config.*`: an auto-discovered root config would also apply to
// ad-hoc `vitest run <file>` calls made from the repo root (docker-build-validation.yml does one)
// and silently filter out every file outside this include.

// Lint tests write throwaway fixtures inside real workspaces (apps/web, packages/types, ...), and
// some lint those workspaces type-aware. oxlint-tsgolint lists every file a workspace's tsconfig
// includes, so a fixture another test file deletes mid-run fails it with "Invalid tsconfig" and
// drops every type-aware diagnostic. These files run one at a time, after the others; a new test
// that writes into a workspace is named `*lint*.test.ts`.
const WORKSPACE_LINT_TESTS = ["scripts/*lint*.test.ts"];

// Lint tests write throwaway `*.test.ts` fixtures here (@formbricks/config-oxlint/fixture-dirs).
const exclude = [...configDefaults.exclude, FIXTURE_DIR_EXCLUDE];

// Most of these tests spawn real processes (bash, git, openssl, oxlint). Alone one takes ~50 ms, but
// `pnpm test` runs this suite beside every workspace's tests, where the CPU contention made single
// tests take 5-9 s against Vitest's 5 s default (ENG-8014, seen in CI while its packages job did the
// same; the suite has a job of its own there now, test.yml). A test that sets its own timeout keeps it.
const SPAWNING_TEST_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: SPAWNING_TEST_TIMEOUT_MS,
    projects: [
      {
        extends: true,
        test: {
          name: "root",
          include: ["scripts/**/*.test.ts", ".github/**/*.test.ts"],
          exclude: [...exclude, ...WORKSPACE_LINT_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "workspace-lint",
          include: WORKSPACE_LINT_TESTS,
          exclude,
          fileParallelism: false,
        },
      },
    ],
  },
});
