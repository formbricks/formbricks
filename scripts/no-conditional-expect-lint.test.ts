import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `vitest/no-conditional-expect` is on in every workspace except apps/web, which still carries a
 * backlog and turns it on path by path (ENG-7405). `packages/cache` and `packages/storage` went first
 * (ENG-7979); the rest outside apps/web followed (ENG-7980). An `expect` inside a `catch` or an `if`
 * can be skipped, so the test passes without asserting anything.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const FILE = "src/no-conditional-expect.test.ts";

// One workspace per lint tier, and apps/web, which still sits on the backlog as a guard that its
// "off" stays until its own pieces land.
const cases: Record<string, { dir: string; severity: "error" | undefined }> = {
  "packages/cache": { dir: dirOf("../packages/cache/"), severity: "error" },
  "packages/storage": { dir: dirOf("../packages/storage/"), severity: "error" },
  "packages/js-core": { dir: dirOf("../packages/js-core/"), severity: "error" },
  "packages/logger": { dir: dirOf("../packages/logger/"), severity: "error" },
  "packages/surveys": { dir: dirOf("../packages/surveys/"), severity: "error" },
  "apps/storybook": { dir: dirOf("../apps/storybook/"), severity: "error" },
  scripts: { dir: dirOf("./"), severity: "error" },
  "apps/web (still on the backlog)": { dir: dirOf("../apps/web/"), severity: undefined },
};

const SOURCE = `import { expect, test } from "vitest";

test("throws", () => {
  try {
    JSON.parse("{");
  } catch (error) {
    expect(error).toBeInstanceOf(SyntaxError);
  }
});
`;

const results = new Map<string, FixtureDiagnostic[]>();

describe("vitest/no-conditional-expect", () => {
  beforeAll(() => {
    for (const [name, { dir }] of Object.entries(cases)) {
      results.set(name, lintFixtures(dir, { [FILE]: SOURCE })[FILE]);
    }
    // One oxlint run per case, each loading its tier's JS plugins; past vitest's 5s default.
  }, 240_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results.get(name)!;
    const finding = diagnostics.find((d) => d.ruleId === "vitest/no-conditional-expect");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
