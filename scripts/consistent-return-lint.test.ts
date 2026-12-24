import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// A `.ts` file the workspace's tsconfig includes, as the rule is type-aware. It type-checks, so a
// typecheck running alongside this test cannot fail on it.
const FILE = "consistent-return.ts";

// Cover each tier and the web paths that previously had separate overrides.
const cases = {
  library: { dir: dirOf("../packages/logger/"), file: FILE },
  react: { dir: dirOf("../packages/survey-ui/"), file: FILE },
  "react-hooks": { dir: dirOf("../packages/surveys/"), file: FILE },
  "next, outside modules/": { dir: dirOf("../apps/web/"), file: `lib/${FILE}` },
  "next, app/ component": {
    dir: dirOf("../apps/web/"),
    file: "app/consistent-return.tsx",
  },
  "next, workflows": { dir: dirOf("../apps/web/"), file: `modules/ee/workflows/${FILE}` },
  "next, survey": { dir: dirOf("../apps/web/"), file: `modules/survey/lib/${FILE}` },
  "next, ui": {
    dir: dirOf("../apps/web/"),
    file: "modules/ui/components/consistent-return.tsx",
  },
  "next, under modules/": { dir: dirOf("../apps/web/"), file: `modules/${FILE}` },
  tooling: { dir: dirOf("./"), file: FILE },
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
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe("error");
  });
});
