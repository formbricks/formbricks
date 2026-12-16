import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `vitest/no-conditional-expect` is off in every workspace through the base backlog. It is turned on
 * workspace by workspace as each one's tests are fixed (ENG-7405); `packages/cache` and
 * `packages/storage` are the first (ENG-7979). An `expect` inside a `catch` or an `if` can be skipped,
 * so the test passes without asserting anything.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const FILE = "src/no-conditional-expect.test.ts";

// The two workspaces that enforce the rule, and one that still sits on the base backlog as a guard
// that the base "off" stays.
const cases: Record<string, { dir: string; severity: "error" | undefined }> = {
  "packages/cache": { dir: dirOf("../packages/cache/"), severity: "error" },
  "packages/storage": { dir: dirOf("../packages/storage/"), severity: "error" },
  "packages/logger (still on the backlog)": { dir: dirOf("../packages/logger/"), severity: undefined },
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
    // Three oxlint runs, each loading its tier's JS plugins; past vitest's 5s default.
  }, 120_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results.get(name)!;
    const finding = diagnostics.find((d) => d.ruleId === "vitest/no-conditional-expect");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
