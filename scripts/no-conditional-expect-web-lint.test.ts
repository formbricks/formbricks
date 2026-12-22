import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * apps/web turns `vitest/no-conditional-expect` on path by path (ENG-7405). Check the real
 * config with an assertion that would silently disappear if the call stopped throwing.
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
  ...Object.fromEntries(
    [
      "parse-v3-surveys-list-query",
      "prepare",
      "prepare.invalid-stored-survey",
      "prepare.patch",
      "reference-validation",
      "serializers.language-selectors",
      "targeting.filter-references",
    ].map((name) => {
      const file = `app/api/v3/surveys/${name}.test.ts`;
      return [file, { file, severity: "error" as const }];
    })
  ),
  "app/api/v3/surveys, a backlog file (ENG-8395)": {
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
  "modules/api/v2/management": {
    file: "modules/api/v2/management/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/api/v2/organizations (backlog)": {
    file: "modules/api/v2/organizations/users/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "modules/api/v2/roles (backlog)": {
    file: "modules/api/v2/roles/lib/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "modules/survey-invites": {
    file: "modules/survey-invites/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/workspaces": {
    file: "modules/workspaces/settings/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/api source file": { file: "modules/api/lib/no-conditional-expect.ts", severity: undefined },
  ...Object.fromEntries(
    [
      "modules/ee/ai-translation",
      "modules/ee/audit-logs",
      "modules/ee/auth",
      "modules/ee/billing",
      "modules/ee/contacts",
      "modules/ee/creatives",
      "modules/ee/dashboard-access",
      "modules/ee/data-retention",
      "modules/ee/feedback-directory",
      "modules/ee/license-check",
      "modules/ee/mailing",
      "modules/ee/member-attributes",
      "modules/ee/quotas",
      "modules/ee/role-management",
      "modules/ee/sso",
      "modules/ee/teams",
      "modules/ee/two-factor-auth",
      "modules/ee/unify-feedback",
      "modules/ee/whitelabel",
      "modules/ee/workflows",
      "modules/mcp",
      "modules/organization",
    ].map((dir) => [dir, { file: `${dir}/lib/no-conditional-expect.test.ts`, severity: "error" as const }])
  ),
  "modules/ee/analysis": {
    file: "modules/ee/analysis/lib/no-conditional-expect.integration.test.ts",
    severity: "error",
  },
  "modules/ee/contacts source file": {
    file: "modules/ee/contacts/lib/no-conditional-expect.ts",
    severity: undefined,
  },
  "EE source file": { file: "modules/ee/workflows/lib/no-conditional-expect.ts", severity: undefined },
  "unlisted EE module": {
    file: "modules/ee/knowledge-graphs/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "modules/survey (ENG-7989)": { file: "modules/survey/no-conditional-expect.test.ts", severity: "error" },
  "modules/survey, nested": {
    file: "modules/survey/editor/lib/no-conditional-expect.test.ts",
    severity: "error",
  },
  "modules/survey source file": {
    file: "modules/survey/editor/lib/no-conditional-expect.ts",
    severity: undefined,
  },
  "unlisted module starting with survey": {
    file: "modules/survey-tools/no-conditional-expect.test.ts",
    severity: undefined,
  },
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
