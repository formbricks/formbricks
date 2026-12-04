import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/shared-ui-control`: apps/web feature code composes the shared components in
 * `modules/ui/components` (docs/agents/ui-components.md), so a raw `<button>` or `<input>` there is a
 * second implementation of one. The rule has a backlog, so it rides the staged-lines mechanism: on in
 * the pre-commit run (OXLINT_SONAR_PARITY set), absent from the whole-repo lint.
 */

const RULE = "formbricks/shared-ui-control";
const webDir = new URL("../apps/web", import.meta.url).pathname;

const component = (jsx: string) => `export const Example = () => ${jsx};\n`;

const flagged: Record<string, string> = {
  "modules/survey/list/button.tsx": component('<button type="button">Save</button>'),
  "modules/survey/list/input.tsx": component('<input type="text" />'),
  "modules/survey/list/checkbox.tsx": component('<input type="checkbox" />'),
  "modules/survey/list/select.tsx": component("<select><option>One</option></select>"),
  "modules/survey/list/textarea.tsx": component("<textarea />"),
  "modules/survey/list/table.tsx": component("<table><tbody /></table>"),
  "modules/survey/list/dialog.tsx": component("<dialog open>Hello</dialog>"),
  // A spread after `type="hidden"` can set another type.
  "modules/survey/list/hidden-then-spread.tsx":
    'declare const props: { type: string };\nexport const Example = () => <input type="hidden" {...props} />;\n',
  "app/(app)/example/page.tsx": component('<button type="button">Save</button>'),
};

const allowed: Record<string, string> = {
  // The shared components are where the raw elements live.
  "modules/ui/components/button/index.tsx": component('<button type="button">Save</button>'),
  // Emails render to HTML for mail clients.
  "modules/email/components/example.tsx": component("<table><tbody /></table>"),
  "modules/survey/list/hidden.tsx": component('<input type="hidden" name="token" value="1" />'),
  "modules/survey/list/shared.tsx": `declare const Button: (props: { children: string }) => null;\n${component("<Button>Save</Button>")}`,
  "modules/survey/list/layout.tsx": component("<div><form><label>Name</label></form></div>"),
  "modules/survey/list/spread-then-hidden.tsx":
    'declare const props: { type: string };\nexport const Example = () => <input {...props} type="hidden" />;\n',
  "modules/survey/list/hidden-expression.tsx": component('<input type={"hidden"} name="token" value="1" />'),
  // Open Graph images are drawn from raw HTML.
  "app/api/v1/example/og/route.tsx": component("<table><tbody /></table>"),
  "modules/survey/list/example.test.tsx": component('<button type="button">Save</button>'),
  "modules/survey/list/components/example/stories.tsx": component('<button type="button">Save</button>'),
};

describe(RULE, () => {
  let staged: Record<string, FixtureDiagnostic[]>;
  let wholeRepo: Record<string, FixtureDiagnostic[]>;
  const hits = (results: Record<string, FixtureDiagnostic[]>, file: string) =>
    results[file].filter((diagnostic) => diagnostic.ruleId === RULE);

  beforeAll(() => {
    const files = { ...flagged, ...allowed };
    staged = lintFixtures(webDir, files, { env: { OXLINT_SONAR_PARITY: "warn" } });
    wholeRepo = lintFixtures(webDir, files, { env: { OXLINT_SONAR_PARITY: "off" } });
  }, 120_000);

  test.each(Object.keys(flagged))("the pre-commit run reports %s", (file) => {
    expect(hits(staged, file)).toEqual([
      expect.objectContaining({
        severity: "warning",
        message: expect.stringContaining("docs/agents/ui-components.md"),
      }),
    ]);
  });

  test("names the component that replaces the element", () => {
    expect(hits(staged, "modules/survey/list/button.tsx")[0].message).toContain(
      "@/modules/ui/components/button"
    );
  });

  test.each(Object.keys(allowed))("allows %s", (file) => {
    expect(hits(staged, file)).toEqual([]);
  });

  // The backlog (193 elements in 142 files when the rule landed) stays out of `pnpm lint` until it is fixed.
  test("the whole-repo lint leaves the rule out", () => {
    for (const file of Object.keys(flagged)) expect(hits(wholeRepo, file)).toEqual([]);
  });
});
