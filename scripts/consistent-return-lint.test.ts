import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `typescript/consistent-return` left the base backlog for every workspace but apps/web, which keeps it
 * off until the two apps/web pieces of ENG-7406 land. A function that returns a value on one path and
 * nothing on another reports as an error in every other tier.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// One workspace per tier, plus the repo-tooling config, with the severity each one reports at.
const tiers: Record<string, { dir: string; severity: "error" | undefined }> = {
  library: { dir: dirOf("../packages/logger/"), severity: "error" },
  react: { dir: dirOf("../packages/survey-ui/"), severity: "error" },
  "react-hooks": { dir: dirOf("../packages/surveys/"), severity: "error" },
  next: { dir: dirOf("../apps/web/"), severity: undefined },
  tooling: { dir: dirOf("./"), severity: "error" },
};

// A `.ts` file the workspace's tsconfig includes, as the rule is type-aware. It type-checks, so a
// typecheck running alongside this test cannot fail on it.
const FILE = "consistent-return.ts";
const SOURCE = `export const f = (value: number) => {
  if (value > 1) {
    return value;
  }
  return;
};
`;

const results = new Map<string, FixtureDiagnostic[]>();

describe("typescript/consistent-return", () => {
  beforeAll(() => {
    for (const [tier, { dir }] of Object.entries(tiers)) {
      results.set(tier, lintFixtures(dir, { [FILE]: SOURCE }, { typeAware: true })[FILE]);
    }
    // Five type-aware oxlint runs, each loading its tier's JS plugins; well past vitest's 5s default.
  }, 180_000);

  test.each(Object.keys(tiers))("%s tier", (tier) => {
    const diagnostics = results.get(tier)!;
    const finding = diagnostics.find((d) => d.ruleId === "typescript/consistent-return");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(tiers[tier].severity);
  });
});
