import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

/**
 * Screen-reader text goes through `t()` like visible text does (ENG-3966): a German or Japanese user
 * otherwise hears "Close" or "Drag to reorder block" in English. This guard finds an accessible name
 * written as an English literal — `aria-label="Close"`, ``aria-label={`Recall: ${label}`}`` or
 * `<span className="sr-only">Close</span>` — in the app's components. It reads source text, so a literal
 * built another way (a `{"…"}` expression, sr-only text with more classes) passes unseen.
 *
 * `KNOWN_OFFENDERS` lists the files that still had one when the guard landed, with their count. It only
 * shrinks: translate one and lower its number (or drop the file); a new literal anywhere else fails.
 */
const KNOWN_OFFENDERS: Record<string, number> = {
  "app/(app)/workspaces/[workspaceId]/settings/account/notifications/components/NotificationSwitch.tsx": 1,
  "app/(app)/workspaces/[workspaceId]/settings/account/profile/components/password-confirmation-modal.tsx": 1,
  "modules/analysis/components/ShareSurveyLink/components/SurveyLinkDisplay.tsx": 1,
  "modules/analysis/components/SingleResponseCard/components/SingleResponseCardHeader.tsx": 2,
  "modules/organization/settings/teams/components/invite-member/share-invite-modal.tsx": 1,
  "modules/survey/editor/components/create-new-action-tab.tsx": 1,
  "modules/survey/editor/components/element-option-choice.tsx": 2,
  "modules/survey/editor/components/embedded-field-form.tsx": 1,
  "modules/ui/components/alert/index.tsx": 1,
  "modules/ui/components/breadcrumb/index.tsx": 2,
  "modules/ui/components/card/index.tsx": 1,
  "modules/ui/components/data-table/components/selection-column.tsx": 2,
  "modules/ui/components/editor/components/recall-node.tsx": 1,
  "modules/ui/components/iconbar/index.tsx": 1,
  "modules/ui/components/preview-survey/index.tsx": 1,
  "modules/ui/components/sidebar/index.tsx": 2,
  "modules/ui/components/tab-nav/index.tsx": 1,
};

const WEB_ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["app", "modules", "lib"];

// A string-literal aria-label holding a letter, a template-literal one that starts with words, or sr-only
// text written straight into the JSX.
const LITERAL_ACCESSIBLE_NAME =
  /aria-label="[^"{]*[A-Za-z][^"]*"|aria-label=\{`[A-Za-z]|className="sr-only">[^<{]*[A-Za-z][^<{]*</g;

const isScanned = (file: string) =>
  file.endsWith(".tsx") && !file.endsWith(".test.tsx") && !file.endsWith("stories.tsx");

const listTsxFiles = (dir: string): string[] =>
  readdirSync(path.join(WEB_ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && isScanned(entry.name))
    .map((entry) => path.relative(WEB_ROOT, path.join(entry.parentPath, entry.name)));

const countLiteralNames = (): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const file of SCANNED_DIRS.flatMap(listTsxFiles)) {
    const matches = readFileSync(path.join(WEB_ROOT, file), "utf8").match(LITERAL_ACCESSIBLE_NAME);
    if (matches) counts[file.split(path.sep).join("/")] = matches.length;
  }
  return counts;
};

describe("hard-coded accessible names", () => {
  const counts = countLiteralNames();

  test("no file outside the known offenders writes an accessible name as an English literal", () => {
    const newOffenders = Object.keys(counts).filter((file) => !(file in KNOWN_OFFENDERS));
    expect(newOffenders).toEqual([]);
  });

  test("a known offender never gains a literal accessible name", () => {
    const grown = Object.entries(counts).filter(([file, count]) => count > (KNOWN_OFFENDERS[file] ?? 0));
    expect(grown).toEqual([]);
  });

  test("the known-offender list shrinks as files are translated", () => {
    const stale = Object.entries(KNOWN_OFFENDERS).filter(([file, count]) => (counts[file] ?? 0) < count);
    expect(stale).toEqual([]);
  });
});
