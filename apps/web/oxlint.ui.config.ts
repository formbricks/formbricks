import { TEST_FILES, stagedSeverity } from "@formbricks/config-oxlint/sonar-parity";

/*
 * Feature code composes the shared components in `modules/ui/components`; a raw control there is a second
 * implementation of one. The rule has a backlog (193 elements in 142 files when it landed), so it rides
 * the staged-lines mechanism (packages/config-oxlint/sonar-parity.mjs): the pre-commit hook fails a new
 * raw control, and the whole-repo lint leaves the rule out.
 *
 * A file that has to hold a raw control goes into RAW_CONTROL_FILES with its reason. An inline disable
 * comment does not work here: the whole-repo lint, where the rule is off, reports it as unused.
 */
const RAW_CONTROL_FILES: string[] = [
  // The picture card stacks a responsive image and count row above a full-width progress bar.
  // Button's default inline-flex layout and fixed height would put the bar beside the image.
  "app/(app)/workspaces/*/surveys/*/(analysis)/summary/components/PictureChoiceSummary.tsx",
  // Rendered into survey emails (modules/email/components/preview-email-template.tsx), where Gmail needs a
  // table layout with inline styles, not the app's Tailwind-classed Table.
  "modules/analysis/components/RatingSmiley/index.tsx",
  // A code editor: its text has to sit exactly on the line gutter, line marks and wrap mirror drawn around
  // it, which `Textarea`'s own border, padding and focus ring would shift.
  "modules/custom-css/components/css-code-field.tsx",
  // The Upload translations button opens a hidden file picker: no shared component is a button that opens
  // a file dialog (`FileInput` uploads to storage, `FileDropZone` is a drop target only).
  "modules/survey/multi-language-surveys/components/translations-workbook-actions.tsx",
  // The template cards stack an icon above a title and a wrapping description. Button's inline-flex row,
  // fixed height and small icons would undo that.
  "modules/survey/list/components/featured-templates.tsx",
];

const SHARED_UI_COMPONENTS = {
  button: "`Button` (@/modules/ui/components/button)",
  input: "`Input`, `Checkbox`, `RadioGroup`, `Switch` or `FileInput` (@/modules/ui/components/<name>)",
  select: "`Select` (@/modules/ui/components/select)",
  textarea: "`Textarea` (@/modules/ui/components/textarea)",
  table:
    "`Table` (@/modules/ui/components/table), `SettingsTable` (@/modules/ui/components/settings-table) or `ListTable` (@/modules/ui/components/table-toolbar)",
  dialog: "`Dialog` (@/modules/ui/components/dialog)",
};

/*
 * The lines of docs/agents/ui-components.md "Rules" that one file can show (formbricks/ui-rules): dialog
 * footer buttons, destructive only on a dialog's confirm, tooltips on icon-only buttons, toast actions.
 * The shared components, which draw these on purpose, and stories and tests are outside it. A file that
 * departs from a rule for a reason the guide names goes into UI_RULE_EXCEPTIONS with that reason.
 */
const UI_RULE_EXCEPTIONS: string[] = [];

export const uiRules = () => [
  {
    files: ["app/**/*.{ts,tsx}", "modules/**/*.{ts,tsx}"],
    excludeFiles: [
      "modules/ui/**",
      "modules/email/**",
      "app/api/**",
      "**/stories.tsx",
      ...TEST_FILES,
      ...UI_RULE_EXCEPTIONS,
    ],
    rules: { "formbricks/ui-rules": "error" as const },
  },
];

export const sharedUiControl = () => {
  const severity = stagedSeverity();
  if (severity === "off") return [];
  // Typed as a tuple: an inferred array has no severity at a fixed position.
  const options: [typeof severity, { components: Record<string, string>; guide: string }] = [
    severity,
    {
      components: SHARED_UI_COMPONENTS,
      guide: "docs/agents/ui-components.md maps each need to its component.",
    },
  ];
  return [
    {
      files: ["app/**/*.tsx", "modules/**/*.tsx"],
      // The shared components themselves, and emails and API routes (Open Graph images), which render
      // to HTML outside the app.
      excludeFiles: [
        "modules/ui/**",
        "modules/email/**",
        "app/api/**",
        "**/stories.tsx",
        ...TEST_FILES,
        ...RAW_CONTROL_FILES,
      ],
      rules: {
        "formbricks/shared-ui-control": options,
      },
    },
  ];
};
