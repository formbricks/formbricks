import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";
import rootConfig from "../oxlint.config";

/*
 * Every tier runs oxlint's `correctness` and `suspicious` categories at "error" (ENG-7329). The rules
 * they turn on sit at zero, so a clean lint run cannot show they still report; one failing fixture per
 * category, linted through each tier's real config, does. The same run pins the category options the
 * repo tunes and one of the rules `base.mjs` turns off as clashing with a repo convention.
 */

const webTestFiles = ["shadow.test.ts", "shadow.test.tsx", "__tests__/shadow.ts"];
const shadowFixture = `export const f = (value: number) => {
  const inner = (value: number) => value + 1;
  return inner(value);
};
`;

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const buttonWithLabel = (spans: number) =>
  `export const Named = () => <button type="button">${"<span>".repeat(spans)}Save${"</span>".repeat(spans)}</button>;\n`;

// One workspace per tier, plus the repo-tooling config.
const workspaces: Record<string, string> = {
  library: dirOf("../packages/logger/"),
  react: dirOf("../packages/survey-ui/"),
  "react-hooks": dirOf("../packages/surveys/"),
  next: dirOf("../apps/web/"),
  tooling: dirOf("./"),
};

const categoryFixtures: Record<string, { rule: string; source: string }> = {
  correctness: { rule: "no-caller", source: "export function f() {\n  return arguments.callee;\n}\n" },
  suspicious: {
    rule: "no-unneeded-ternary",
    source: "export const f = (a: number) => (a > 1 ? true : false);\n",
  },
};

const conventionFixtures = {
  // Vitest's `expect` takes a failure message, and a wrapped test takes its title from a variable.
  // Not named `*.test.ts`: oxlint's vitest rules apply to any file, and a test-named fixture inside a
  // workspace is collected by that workspace's vitest run when Turbo runs it alongside this one.
  "convention-vitest.ts": `import { expect, test } from "vitest";
const run = (title: string) => {
  test(title, () => {
    expect(1, "one is one").toBe(1);
  });
};
run("adds");
`,
  // The automatic JSX runtime needs no React in scope.
  "convention.tsx": "export const C = () => <div />;\n",
};

// Positive controls for the fixture above: three arguments to `expect` (one past `maxArgs`) and an empty
// literal title (which `allowArguments` does not exempt) must report, so the absence of
// `vitest/valid-expect` and `vitest/valid-title` above is not vacuous. A `.js` file: the three-argument
// `expect` is a type error, and a `.ts` fixture written into apps/web falls inside its tsconfig's
// `**/*.ts`, so a typecheck or build running at the same time would fail on it.
const controlFixtures = {
  "invalid-vitest.js": `import { expect, test } from "vitest";
test("adds", () => {
  expect(1, "one is one", "extra").toBe(1);
});
test("", () => {});
`,
};

let results: Record<string, Record<string, FixtureDiagnostic[]>>;

describe("every tier runs oxlint's correctness and suspicious categories", () => {
  beforeAll(() => {
    results = Object.fromEntries(
      Object.entries(workspaces).map(([tier, dir]) => [
        tier,
        lintFixtures(dir, {
          ...Object.fromEntries(
            Object.entries(categoryFixtures).map(([category, { source }]) => [`${category}.ts`, source])
          ),
          ...conventionFixtures,
          ...controlFixtures,
          "shadow.ts": shadowFixture,
          ...(tier === "next" && Object.fromEntries(webTestFiles.map((file) => [file, shadowFixture]))),
          "empty-control.tsx": 'export const Empty = () => <button type="button" />;\n',
          "two-spans.tsx": buttonWithLabel(2),
          "three-spans.tsx": buttonWithLabel(3),
          "four-spans.tsx": buttonWithLabel(4),
        }),
      ])
    );
    // Five oxlint runs, each loading its tier's JS plugins; well past vitest's 5s default.
  }, 120_000);

  test.each(webTestFiles)("no-shadow reports as an error in apps/web/%s", (file) => {
    expect(results.next[file]).toContainEqual(
      expect.objectContaining({ ruleId: "no-shadow", severity: "error" })
    );
  });

  describe.each(["react", "react-hooks", "next"])("%s controls", (tier) => {
    const ruleId = "jsx-a11y/control-has-associated-label";

    test.each(["two-spans.tsx", "three-spans.tsx"])("accepts nested text in %s", (file) => {
      expect(results[tier][file].map((diagnostic) => diagnostic.ruleId)).not.toContain(ruleId);
    });

    test.each(["empty-control.tsx", "four-spans.tsx"])("reports no label within depth 4 in %s", (file) => {
      expect(results[tier][file]).toContainEqual(expect.objectContaining({ ruleId, severity: "error" }));
    });
  });

  describe.each(Object.keys(workspaces))("%s", (tier) => {
    test.each(Object.entries(categoryFixtures))("%s reports as an error", (category, { rule }) => {
      const diagnostics = results[tier][`${category}.ts`];
      expect(diagnostics, JSON.stringify(diagnostics)).toContainEqual(
        expect.objectContaining({ ruleId: rule, severity: "error" })
      );
    });

    test("no-shadow reports as an error", () => {
      const diagnostics = results[tier]["shadow.ts"];
      const shadow = diagnostics.find((diagnostic) => diagnostic.ruleId === "no-shadow");
      expect(shadow?.severity, JSON.stringify(diagnostics)).toBe("error");
    });

    test("vitest rules run on the non-test-named fixture: a third `expect` argument reports", () => {
      const diagnostics = results[tier]["invalid-vitest.js"];
      expect(diagnostics, JSON.stringify(diagnostics)).toContainEqual(
        expect.objectContaining({ ruleId: "vitest/valid-expect", severity: "error" })
      );
    });

    test("vitest/valid-title runs: an empty literal title reports", () => {
      const diagnostics = results[tier]["invalid-vitest.js"];
      expect(diagnostics, JSON.stringify(diagnostics)).toContainEqual(
        expect.objectContaining({ ruleId: "vitest/valid-title", severity: "error" })
      );
    });

    test("a message to `expect`, a variable test title and JSX without React pass", () => {
      const diagnostics = [...results[tier]["convention-vitest.ts"], ...results[tier]["convention.tsx"]].map(
        (d) => d.ruleId
      );
      expect(diagnostics).not.toContain("vitest/valid-expect");
      expect(diagnostics).not.toContain("vitest/valid-title");
      expect(diagnostics).not.toContain("react/react-in-jsx-scope");
    });
  });
});

// oxlint takes `reportUnusedDisableDirectives` only from the root config, so a fixture cannot re-export
// it; its categories, which cover the root config files and docs/, are pinned directly.
test("the root config runs the same categories", () => {
  expect(rootConfig.categories).toEqual({ correctness: "error", suspicious: "error" });
});
