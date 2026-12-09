import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `typescript/no-misused-spread` and `typescript/unbound-method` left the `categoryRulesOff` backlog
 * in `packages/config-oxlint/base.mjs` (ENG-7891). Both sit at zero, so a clean lint run cannot show
 * they still report; one failing fixture each, linted with type information through every tier's real
 * config, does. Test files keep `unbound-method` off, as `expect(mock.fn)` passes a method unbound by
 * design: the surveys fixture pins that exemption.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// One workspace per tier, plus the repo-tooling config.
const workspaces: Record<string, string> = {
  library: dirOf("../packages/logger/"),
  react: dirOf("../packages/survey-ui/"),
  "react-hooks": dirOf("../packages/surveys/"),
  next: dirOf("../apps/web/"),
  tooling: dirOf("./"),
};

const fixtures: Record<string, string> = {
  "typescript/no-misused-spread": "export const chars = (value: string) => [...value];\n",
  "typescript/unbound-method":
    "class C {\n  m() {\n    return this;\n  }\n}\nexport const f = (c: C) => {\n  const { m } = c;\n  return m;\n};\n",
};

const fileFor = (rule: string) => `type-aware-backlog/${rule.split("/")[1]}.ts`;
const SURVEYS_TEST_FILE = "type-aware-backlog/unbound-method.test.ts";

let results: Record<string, Record<string, FixtureDiagnostic[]>>;

describe("every tier runs no-misused-spread and unbound-method", () => {
  beforeAll(() => {
    results = Object.fromEntries(
      Object.entries(workspaces).map(([tier, dir]) => [
        tier,
        lintFixtures(
          dir,
          {
            ...Object.fromEntries(Object.entries(fixtures).map(([rule, source]) => [fileFor(rule), source])),
            ...(tier === "react-hooks" ? { [SURVEYS_TEST_FILE]: fixtures["typescript/unbound-method"] } : {}),
          },
          { typeAware: true }
        ),
      ])
    );
    // Five type-aware oxlint runs, apps/web's building its whole TypeScript program; well past 5s.
  }, 300_000);

  describe.each(Object.keys(workspaces))("%s", (tier) => {
    test.each(Object.keys(fixtures))("%s reports as an error", (rule) => {
      const diagnostics = results[tier][fileFor(rule)];
      expect(diagnostics, JSON.stringify(diagnostics)).toContainEqual(
        expect.objectContaining({ ruleId: rule, severity: "error" })
      );
    });
  });

  test("surveys keeps unbound-method off in tests, where `expect(mock.fn)` passes methods unbound", () => {
    const diagnostics = results["react-hooks"][SURVEYS_TEST_FILE];
    expect(
      diagnostics.map((d) => d.ruleId),
      JSON.stringify(diagnostics)
    ).not.toContain("typescript/unbound-method");
  });
});
