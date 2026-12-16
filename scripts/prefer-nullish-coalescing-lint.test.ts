import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `typescript/prefer-nullish-coalescing` (Sonar S6606) is "off" in apps/web while its backlog stands
 * (ENG-7415). ENG-7970 turns it on for `modules/` directories `account` through `ee`, and ENG-7976 for
 * `email` through `workspaces` except `survey`, and ENG-7977 for apps/web outside `modules/`.
 * `modules/survey` (ENG-8248) keeps the "off" until its sites are fixed. Tests stay off everywhere, as
 * in `sonarParityTyped()`.
 */

const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));

// A `.ts` file apps/web's tsconfig includes, as the rule is type-aware. It type-checks, so a typecheck
// running alongside this test cannot fail on it.
const SOURCE = 'export const f = (value: string | undefined) => value || "fallback";\n';

// The path each fixture sits at and the severity it reports at.
const cases: Record<string, { file: string; severity: "error" | undefined }> = {
  "modules/account": { file: "modules/account/prefer-nullish-coalescing.ts", severity: "error" },
  "modules/auth": { file: "modules/auth/prefer-nullish-coalescing.ts", severity: "error" },
  "modules/deletion-cleanup": {
    file: "modules/deletion-cleanup/prefer-nullish-coalescing.ts",
    severity: "error",
  },
  "modules/ee, nested": { file: "modules/ee/quotas/prefer-nullish-coalescing.tsx", severity: "error" },
  "modules/ee, a test": { file: "modules/ee/prefer-nullish-coalescing.test.ts", severity: undefined },
  "modules/email": { file: "modules/email/prefer-nullish-coalescing.ts", severity: "error" },
  "modules/ui, nested": { file: "modules/ui/components/prefer-nullish-coalescing.tsx", severity: "error" },
  "modules/upsell": { file: "modules/upsell/prefer-nullish-coalescing.ts", severity: "error" },
  "modules/workspaces": { file: "modules/workspaces/prefer-nullish-coalescing.ts", severity: "error" },
  "modules/survey-invites": {
    file: "modules/survey-invites/prefer-nullish-coalescing.ts",
    severity: "error",
  },
  "modules/ui, a test": { file: "modules/ui/prefer-nullish-coalescing.test.ts", severity: undefined },
  "modules/survey, not yet": { file: "modules/survey/prefer-nullish-coalescing.ts", severity: undefined },
  "modules/survey, a nested lib/": {
    file: "modules/survey/lib/prefer-nullish-coalescing.ts",
    severity: undefined,
  },
  "modules/survey, an instrumentation file": {
    file: "modules/survey/instrumentation-prefer-nullish-coalescing.ts",
    severity: undefined,
  },
  "lib/, outside modules": { file: "lib/prefer-nullish-coalescing.ts", severity: "error" },
  "app/, nested": { file: "app/api/v3/prefer-nullish-coalescing.ts", severity: "error" },
  "app/, a test": { file: "app/api/v3/prefer-nullish-coalescing.test.ts", severity: undefined },
  "scripts/": { file: "scripts/prefer-nullish-coalescing.ts", severity: "error" },
  "a root instrumentation file": { file: "instrumentation-prefer-nullish-coalescing.ts", severity: "error" },
};

let results: Record<string, FixtureDiagnostic[]>;

describe("typescript/prefer-nullish-coalescing in apps/web", () => {
  beforeAll(() => {
    results = lintFixtures(
      webDir,
      Object.fromEntries(Object.values(cases).map(({ file }) => [file, SOURCE])),
      { typeAware: true }
    );
    // Builds apps/web's TypeScript program once; well past vitest's 5s default.
  }, 180_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results[cases[name].file];
    const finding = diagnostics.find((d) => d.ruleId === "typescript/prefer-nullish-coalescing");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
