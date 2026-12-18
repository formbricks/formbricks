import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/ui-rules`: the lines of docs/agents/ui-components.md "Rules" that one file can show. Each
 * flagged fixture brings back one mistake the UI Unification project removed; each allowed fixture is
 * the shape the guide asks for, or a documented exception the rule must leave alone.
 */

const RULE = "formbricks/ui-rules";
const webDir = new URL("../apps/web", import.meta.url).pathname;

const HEADER = `
declare const Button: (props: Record<string, unknown>) => null;
declare const Dialog: (props: Record<string, unknown>) => null;
declare const DialogContent: (props: Record<string, unknown>) => null;
declare const DialogFooter: (props: Record<string, unknown>) => null;
declare const t: (key: string) => string;
declare const toast: ((message: unknown) => void) & { success: (message: unknown) => void; loading: (message: unknown) => void };
`;
const file = (body: string) => `${HEADER}\nexport const Example = () => ${body};\n`;
const inDialog = (buttons: string) =>
  file(`<Dialog><DialogContent><DialogFooter>${buttons}</DialogFooter></DialogContent></Dialog>`);

const flagged: Record<string, string> = {
  "modules/survey/list/sm-footer.tsx": inDialog('<Button size="sm">Save</Button>'),
  "modules/survey/list/ghost-cancel.tsx": inDialog('<Button variant="ghost">{t("common.cancel")}</Button>'),
  "modules/survey/list/outline-cancel.tsx": inDialog('<Button variant="outline">Cancel</Button>'),
  // A Cancel with no variant is a second primary button in the footer.
  "modules/survey/list/default-cancel.tsx": inDialog(
    '<Button>{t("common.cancel")}</Button><Button>Rename</Button>'
  ),
  "modules/survey/list/destructive-trigger.tsx": file(
    '<Button variant="destructive">Delete workspace</Button>'
  ),
  "modules/survey/list/title-icon.tsx": file('<Button size="icon" title="Delete" aria-label="Delete" />'),
  "modules/survey/list/toast-action.tsx": `${HEADER}\nexport const run = () => toast.success(() => <span>Saved <Button>Undo</Button></span>);\n`,
  "app/(app)/example/page.tsx": inDialog('<Button size="sm">Save</Button>'),
};

const allowed: Record<string, string> = {
  "modules/survey/list/footer-ok.tsx": inDialog(
    '<Button variant="secondary">{t("common.cancel")}</Button><Button variant="destructive">Delete survey</Button>'
  ),
  // A ghost footer button that is not Cancel (the 2FA dialog's factor switch).
  "modules/survey/list/ghost-switch.tsx": inDialog(
    '<Button variant="ghost">Use a backup code instead</Button>'
  ),
  // Previous / next icon buttons move between responses (documented exception).
  "modules/survey/list/outline-nav.tsx": inDialog(
    '<Button variant="outline" size="icon" aria-label="Next" />'
  ),
  "modules/survey/list/sm-page.tsx": file('<Button size="sm" variant="secondary">Save</Button>'),
  "modules/survey/list/icon-no-title.tsx": file('<Button size="icon" aria-label="Delete" />'),
  // A loading toast with a status line offers no action.
  "modules/survey/list/toast-status.tsx": `${HEADER}\nexport const run = () => toast.loading(<span>Drafting answers</span>);\n`,
  "modules/survey/list/toast-text.ts": `${HEADER}\nexport const run = () => toast.success("Survey paused");\n`,
  // The shared components draw these on purpose.
  "modules/ui/components/delete-dialog/index.tsx": file('<Button variant="destructive">Delete</Button>'),
  "modules/survey/list/components/example/stories.tsx": file('<Button variant="destructive">Delete</Button>'),
};

describe(RULE, () => {
  let results: Record<string, FixtureDiagnostic[]>;
  const hits = (fileName: string) => results[fileName].filter((diagnostic) => diagnostic.ruleId === RULE);

  beforeAll(() => {
    results = lintFixtures(webDir, { ...flagged, ...allowed });
  }, 120_000);

  test.each(Object.keys(flagged))("reports %s", (fileName) => {
    expect(hits(fileName)).toEqual([
      expect.objectContaining({
        severity: "error",
        message: expect.stringContaining("docs/agents/ui-components.md"),
      }),
    ]);
  });

  test.each(Object.keys(allowed))("allows %s", (fileName) => {
    expect(hits(fileName)).toEqual([]);
  });
});
