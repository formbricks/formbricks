import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * apps/web turns `vitest/no-conditional-expect` on path by path (ENG-7405). ENG-7984 turns it on for
 * the tests under `app/api/v3/` and `app/api/internal/`, except six tests directly in
 * `app/api/v3/surveys/` that still have a backlog (ENG-8249). ENG-7985 turns it on for the rest of
 * `app/`, `integration/`, `scripts/`, `lingodotdev/` and the root-level tests. ENG-7986 turns it on for
 * `lib/`, `modules/auth/` and `modules/brand-kits/`; ENG-7987 covers seven directories under `modules/ee/`.
 * An `expect` inside a `catch` or an `if` can be skipped, so the test passes without asserting anything.
 */

const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));

const SOURCE = `import { expect, test } from "vitest";

test("throws", () => {
  try {
    JSON.parse("{");
  } catch (error) {
    expect(error).toBeInstanceOf(SyntaxError);
  }
});
`;

// The path each fixture sits at and the severity it reports at.
const cases: Record<string, { file: string; severity: "error" | undefined }> = {
  "app/api/v3, nested": { file: "app/api/v3/creatives/no-conditional-expect.test.ts", severity: "error" },
  "app/api/internal, nested": {
    file: "app/api/internal/heic-conversions/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, a subdirectory": {
    file: "app/api/v3/surveys/generate/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, directly in it": {
    file: "app/api/v3/surveys/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, a backlog file (ENG-8249)": {
    file: "app/api/v3/surveys/schemas.test.ts",
    severity: undefined,
  },
  "app/api/v1": { file: "app/api/v1/management/no-conditional-expect.test.ts", severity: "error" },
  "app/api/v2": { file: "app/api/v2/no-conditional-expect.test.ts", severity: "error" },
  "app/(app)": { file: "app/(app)/workspaces/no-conditional-expect.test.tsx", severity: "error" },
  "app/lib": { file: "app/lib/api/no-conditional-expect.test.ts", severity: "error" },
  "integration/": { file: "integration/no-conditional-expect.integration.test.ts", severity: "error" },
  "scripts/": { file: "scripts/no-conditional-expect.test.ts", severity: "error" },
  "lingodotdev/": { file: "lingodotdev/no-conditional-expect.test.ts", severity: "error" },
  "root-level test": { file: "no-conditional-expect.test.ts", severity: "error" },
  "lib/ (ENG-7986)": { file: "lib/utils/no-conditional-expect.test.ts", severity: "error" },
  "modules/auth (ENG-7986)": { file: "modules/auth/lib/no-conditional-expect.test.ts", severity: "error" },
  "modules/brand-kits (ENG-7986)": {
    file: "modules/brand-kits/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/ai-translation": {
    file: "modules/ee/ai-translation/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/analysis": {
    file: "modules/ee/analysis/lib/no-conditional-expect.integration.test.ts",
    severity: "error",
  },
  "modules/ee/audit-logs": {
    file: "modules/ee/audit-logs/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/auth": {
    file: "modules/ee/auth/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/billing": {
    file: "modules/ee/billing/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/contacts": {
    file: "modules/ee/contacts/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee/creatives": {
    file: "modules/ee/creatives/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/ee outside the rollout": {
    file: "modules/ee/workflows/lib/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "modules/ee/contacts source file": {
    file: "modules/ee/contacts/lib/no-conditional-expect.ts",
    severity: undefined,
  },
  "modules (not yet)": { file: "modules/survey/no-conditional-expect.test.ts", severity: undefined },
  "modules, a name that starts with auth (not yet)": {
    file: "modules/authorization/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "source file (the rule is test-only)": { file: "app/lib/no-conditional-expect.ts", severity: undefined },
  "lib/ source file (the rule is test-only)": {
    file: "lib/utils/no-conditional-expect.ts",
    severity: undefined,
  },
  "modules/auth source file (the rule is test-only)": {
    file: "modules/auth/lib/no-conditional-expect.ts",
    severity: undefined,
  },
};

let results: Record<string, FixtureDiagnostic[]>;

describe("vitest/no-conditional-expect in apps/web", () => {
  beforeAll(() => {
    results = lintFixtures(
      webDir,
      Object.fromEntries(Object.values(cases).map(({ file }) => [file, SOURCE]))
    );
    // One oxlint run loading apps/web's JS plugins; past vitest's 5s default.
  }, 120_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results[cases[name].file];
    const finding = diagnostics.find((d) => d.ruleId === "vitest/no-conditional-expect");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
