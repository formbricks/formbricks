import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `typescript/consistent-return` left the base backlog for every workspace. apps/web turns it on
 * outside `modules/` (ENG-7872) and in the survey and ui modules (ENG-7871). A
 * function that returns a value on one path and nothing on another reports as an error wherever it is on.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// A `.ts` file the workspace's tsconfig includes, as the rule is type-aware. It type-checks, so a
// typecheck running alongside this test cannot fail on it.
const FILE = "consistent-return.ts";

// One workspace per tier, plus the repo-tooling config, with the path the fixture sits at and the
// severity it reports at. apps/web is checked on both sides of its `modules/` override.
const cases: Record<string, { dir: string; file: string; severity: "error" | undefined }> = {
  library: { dir: dirOf("../packages/logger/"), file: FILE, severity: "error" },
  react: { dir: dirOf("../packages/survey-ui/"), file: FILE, severity: "error" },
  "react-hooks": { dir: dirOf("../packages/surveys/"), file: FILE, severity: "error" },
  "next, outside modules/": { dir: dirOf("../apps/web/"), file: `lib/${FILE}`, severity: "error" },
  "next, app/ component": {
    dir: dirOf("../apps/web/"),
    file: "app/consistent-return.tsx",
    severity: "error",
  },
  "next, survey": { dir: dirOf("../apps/web/"), file: `modules/survey/lib/${FILE}`, severity: "error" },
  "next, ui": {
    dir: dirOf("../apps/web/"),
    file: "modules/ui/components/consistent-return.tsx",
    severity: "error",
  },
  "next, under modules/": { dir: dirOf("../apps/web/"), file: `modules/${FILE}`, severity: undefined },
  tooling: { dir: dirOf("./"), file: FILE, severity: "error" },
};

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
    for (const [name, { dir, file }] of Object.entries(cases)) {
      results.set(name, lintFixtures(dir, { [file]: SOURCE }, { typeAware: true })[file]);
    }
    // Multiple type-aware oxlint runs, each loading its tier's JS plugins; well past vitest's 5s default.
  }, 240_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results.get(name)!;
    const finding = diagnostics.find((d) => d.ruleId === "typescript/consistent-return");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
