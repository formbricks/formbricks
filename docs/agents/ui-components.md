# UI components

App UI is composed from the shared components in `apps/web/modules/ui/components/<dir>` (imported as
`@/modules/ui/components/<dir>`). Survey UI that respondents see is composed from `@formbricks/survey-ui`
(`packages/survey-ui`). The map below names the component for each need; every directory appears once, and
`apps/web/scripts/ui-components/ui-components.test.ts` fails when a directory is missing from it.

## Workflow

1. Name each piece of the screen (page shell, list, form field, dialog, status, empty state) and look it up
   in the map. Then open the component's `index.tsx` for its props and its `stories.tsx` for usage.
2. Find a screen that already looks like the one you are building (`grep -rl "@/modules/ui/components/<dir>" apps/web/modules apps/web/app`)
   and compose yours the same way.
3. When a component nearly fits, extend it with a prop or variant and add the story.
4. Create a component under `modules/ui/components` only when nothing in the map can carry the interaction.
   Add its row to the map, a `stories.tsx`, and say in the plan and the PR which rows you ruled out and why.

A feature-local component composes these; it holds no hand-rolled `<button>`, `<input>`, `<select>`,
`<textarea>`, `<table>`, `<dialog>`, modal, popover, tooltip or spinner. The pre-commit hook fails a new raw
element of those six (`formbricks/shared-ui-control`); `<input type="hidden">` passes unless a spread after it
can change the type. A file that has to hold one is added, with the reason,
to `RAW_CONTROL_FILES` in `apps/web/oxlint.ui.config.ts`. Icons come from
`lucide-react`; third-party brand marks from `icons`. A view has one primary (default-variant) button; the
destructive variant is for the confirm step of a delete, and the two AI variants are for actions that call a
model.

## Rules

Each rule names the component that carries it as its default, so a call site gets it right without props.
Checks back them up: the `formbricks/ui-rules` lint fails a small or ghost/outline-Cancel dialog footer button,
a `destructive` button outside a dialog, a native `title` on an icon-only button and a toast with a hand-built
action; `scripts/ui-components/sentence-case.test.ts` fails a Title Case en-US label; the tooltip's types
reject `delayDuration`. `/code-review`'s Standards pass checks a diff that touches JSX in `apps/web` against
every rule, including the ones no check can see, such as one primary button per view.

- **One primary action.** A view shows at most one `default` button, the AI variants aside. A settings page
  with several forms gives each form a `secondary` Save, enabled once that form changed, and the verb is
  "Save". Editor headers (survey, Creatives, workflows) use one button size.
- **Destructive only to confirm.** A delete trigger on a page is `secondary`; `destructive` is the confirm
  button of `delete-dialog`.
- **Dialogs.** Footer buttons are default size: Cancel `secondary` on the left, the confirm on the right,
  repeating the trigger's verb ("Delete response"). A confirmation title is a question ("Delete this
  response?"). `confirmation-modal` and `delete-dialog` draw this; a custom dialog footer copies it.
- **Linked items.** When other items depend on what a dialog changes, such as the creatives that open a
  survey or a Pop-up, the dialog names them in `linked-items-alert`: a title saying what links them
  ("Creatives open this Pop-up"), what happens to them or what to do first, then their names. When they
  block the action, check before the confirmation and show a "can't be" dialog instead ("This Pop-up can't
  be deleted") whose button opens the first of them; a refusal from the server (409) opens the same dialog.
- **Tooltips.** `tooltip` and `info-tooltip` are dark and open after 500 ms; no call site passes
  `delayDuration`. An icon-only button gets a tooltip, never a native `title`. A disabled control stays in
  place with a lock icon, and the reason is its tooltip, not a line of text.
- **Toasts.** One line. At most one action, drawn by `action-toast` (`actionToast.success/error`) as a `secondary` `sm` button. A
  status toast repeats the verb ("Survey paused").
- **Status.** `getStatusBadge` (`survey-status-indicator`) is the one map from a status to a `badge` (word and colour), drawn by `StatusBadge`, used by every list,
  summary and detail view. Where status can change, a `secondary` button names the action ("Pause survey",
  "Resume survey", "Reopen survey"); the workflow editor keeps its status as its one primary control.
- **Editor panels.** A folding card in an editor is `editor-panel`: icon, sentence-case title, and when closed a
  one-line summary of its values or the default it falls back to ("Off", "Workspace default"); never a check
  mark. A card with a problem shows the attention dot and opens when a publish is refused for it.
- **Conditions.** `conditions-editor` has one layout, the sentence layout. Rules lead with "If", filters with
  "Where". Segments keep their own editor.
- **Form fields.** Label, help, control, error, in that order; the help is `FormDescription` (12px), the error
  `FormError`.
- **Table row actions.** A text action is `secondary` `sm`; an icon-only action is a `ghost` icon button with a
  tooltip.
- **Recall.** A recall chip is teal (`border-teal-200 bg-teal-50`, `@` in `text-teal-600`), as `editor`'s
  `recall-node.tsx` draws it.
- **Wording.** Labels, titles and buttons are sentence case; proper nouns, product names and acronyms keep
  their capitals.

Deliberate exceptions, each for its reason:

- The Knowledge Graph dialog uses `FieldError` for Name and Import JSON so their errors match the section
  and item errors.
- The integration edit modals (Notion, Airtable, Google Sheets, Slack) keep a `destructive` Delete in the
  footer: it deletes at once, with no confirm step.
- A warning title that explains a consequence stays a statement ("This survey can't be deleted").
- A switch or checkbox row (`advanced-option-toggle`) keeps its label and help beside the control.
- A native `title` stays where it is the full text of a cut-off label (table cells, chips, select items) and
  on iframes.
- The preview's Desktop/Phone switch stays under the preview: it changes only the preview, and no settings card
  holds per-device values. Light/Dark sits in "Colors and text", the card it changes.
- A workflow's Filter step and a quota's inclusion criteria lead with "If": they decide what happens next or what
  counts, they don't search rows.
- The bordered ⋯ row-menu triggers in field and feedback-source rows keep the survey list's look.
- The response modal's previous and next buttons stay `outline`: they move between responses, they don't act on
  one.
- Workflow runs and steps keep their own badge map in `ee/workflows/lib/display.ts`: they are the result of a run
  (Completed, Failed, Running, Skipped), not where an object stands, and need red for a failure.
- Block, welcome and ending cards in the survey editor are the question list, not settings panels, and keep
  their own header.

The design system artifact (https://claude.ai/artifact/HaswgR1B3Wttfihn5r8dzF) shows the components rendered
live with their guidelines, colour and type tokens. It is a snapshot synced from this folder; when the two
disagree, the code is right.

## Map

### Page structure and navigation

| Need                                                              | Use                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Page shell: width and padding, title row with one call to action  | `page-content-wrapper`, `page-header`                                        |
| Tabs under the page title that switch routes                      | `secondary-navigation`                                                       |
| Tabs that switch content in place                                 | `tabs`, `tab-bar`, `tab-nav`                                                 |
| Trail of parent pages, back link                                  | `breadcrumb`, `go-back-button`                                               |
| App sidebar primitives                                            | `sidebar`                                                                    |
| Auth and standalone page header                                   | `header`                                                                     |
| Bordered surface, divider                                         | `card`, `separator`                                                          |
| Selectable card for choosing one of a few options                 | `option-card`                                                                |
| Integration tile with connect and docs links                      | `integration-card`, `connect-integration`, `additional-integration-settings` |
| Row of icon-only actions with tooltips                            | `iconbar`                                                                    |
| Outline of steps and branches                                     | `flow-outline`                                                               |
| Editor top bar: back, name renamed in place, actions; editor tabs | `editor-menu-bar`, `editor-tab-bar`                                          |
| Folding card in an editor: icon, title, summary while closed      | `editor-panel`                                                               |

### Lists and tables

| Need                                                                            | Use                                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| List page: search, filters, sort, column settings and the table under it        | `table-toolbar` (`TableToolbar`, `ListTable`, `TableNoMatch`) |
| Table sorted by clicking a column header                                        | `ListTable` with TanStack's `manualSorting`                   |
| Filter chip whose values an editor pinned for everyone                          | `OpenFilterChip` in `table-toolbar`                           |
| Settings list with fixed columns, loading skeleton and empty message            | `settings-table`                                              |
| Bare table markup for anything else                                             | `table`                                                       |
| Row selection column and bulk-action bar for a TanStack table                   | `data-table`, `control-bar`                                   |
| Stacked content in Sections: rows open in place, reorder, drag between Sections | `content-list`                                                |
| Nothing to show yet                                                             | `empty-state`                                                 |
| Loading                                                                         | `skeleton`, `skeleton-loader`, `loading-spinner`              |
| CSV preview                                                                     | `csv-table`                                                   |

### Actions and status

| Need                                                  | Use                                                                               |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Any button, link styled as a button                   | `button`                                                                          |
| Status word in a pill                                 | `badge`                                                                           |
| Status badge (any status), button that changes status | `survey-status-indicator` (`StatusBadge`, `getStatusBadge`, `StatusActionButton`) |
| Copyable ID                                           | `id-badge`                                                                        |
| Response tag chip, tag picker                         | `tag`, `tags-combobox`, `default-tag`                                             |
| Data type of a field                                  | `data-type-badge`                                                                 |
| Keyboard shortcut                                     | `kbd`                                                                             |
| Person or user avatar                                 | `avatars`                                                                         |
| Progress                                              | `progress-bar`                                                                    |
| AI mark, model activity                               | `ai`                                                                              |

### Forms

| Need                                                                              | Use                                                                                                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Form wiring with react-hook-form: field, label, description, message              | `form`                                                                                                                         |
| Text, password, multi-line, one-time code                                         | `input`, `password-input`, `textarea`, `otp-input`                                                                             |
| Field label, inline field error, summary of a form's errors                       | `label`, `field-error`, `error-summary`                                                                                        |
| On/off                                                                            | `switch`, `checkbox`                                                                                                           |
| Setting that reveals more options when switched on                                | `advanced-option-toggle`                                                                                                       |
| One of a few visible options                                                      | `radio-group`, `options-switch`, `tab-toggle`                                                                                  |
| One of many                                                                       | `select`; with search, grouping or a typed value `input-combo-box`; generic menu button `dropdown-selector`, `filter-dropdown` |
| Several of many                                                                   | `multi-select`                                                                                                                 |
| Number with step buttons, range                                                   | `number-stepper`, `slider`                                                                                                     |
| Date, date range, date with time                                                  | `date-picker`, `date-time-picker`, `calendar`                                                                                  |
| Stats period: preset ranges or a custom range, for numbers over time              | `stats-range-filter`                                                                                                           |
| Time zone (IANA name, searchable, UTC first)                                      | `time-zone-combobox`                                                                                                           |
| Colour                                                                            | `color-picker`                                                                                                                 |
| Colour dot in a summary; kit's email colors as a tiny email in a picker option    | `Swatch`, `EmailLookSwatch` in `modules/brand-kits/components/editor/style-panel.tsx` (not a shared directory)                 |
| Field that follows an inherited value: hint beside the label, reset once set here | `overridable-field`                                                                                                            |
| Search box                                                                        | `search-bar`                                                                                                                   |
| File upload                                                                       | `file-input` (uploads to storage), `file-drop-zone` (drop target only)                                                         |
| Rich text with recall; a visible-text limit with counter (`characterLimit`)       | `editor`                                                                                                                       |
| Rule builder (all/any conditions)                                                 | `conditions-editor`                                                                                                            |
| Command palette, searchable list inside a popover                                 | `command`                                                                                                                      |

### Overlays and feedback

| Need                                                                            | Use                                                                                                      |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Modal                                                                           | `dialog`; with tabs `modal-with-tabs`                                                                    |
| Confirm an action                                                               | `confirmation-modal`, `alert-dialog`                                                                     |
| Confirm a delete                                                                | `delete-dialog`                                                                                          |
| Name what a confirmation affects or what blocks it (creatives that open it)     | `linked-items-alert` in the dialog body                                                                  |
| Side panel                                                                      | `sheet`                                                                                                  |
| Anchored panel, menu                                                            | `popover`, `dropdown-menu`                                                                               |
| One button for a few variants of an action, each with icon tile and description | `action-menu-button`                                                                                     |
| Hint on hover; info icon with help text; full text of a truncated label         | `tooltip`, `info-tooltip`                                                                                |
| Inline message: info, warning, error, success                                   | `alert`                                                                                                  |
| Toast                                                                           | `react-hot-toast` (`toast.success`, `toast.error`); the mount is `toaster-client`                        |
| Toast that offers one action (Undo, Try again, a link)                          | `action-toast` (`actionToast.success`, `actionToast.error`)                                              |
| Error page body                                                                 | `error-component`                                                                                        |
| Feature behind a plan (Upsell access)                                           | `UpsellCard`, `UpsellInline` in `@/modules/upsell/components` (Hidden: `notFound()`)                     |
| Banners for plan limits and storage setup                                       | `limits-reached-banner`, `pending-downgrade-banner`, `storage-not-configured-toast`, `no-mobile-overlay` |

### Text, code and brand

| Need                                   | Use                                                               |
| -------------------------------------- | ----------------------------------------------------------------- |
| Headings and prose                     | `typography`                                                      |
| Code snippet, highlighted search match | `code-block`, `highlighted-text`                                  |
| Email preview in a mail-client frame   | `email-preview-frame`                                             |
| How a shared survey link unfurls       | `link-preview`                                                    |
| Chart                                  | `chart`                                                           |
| Formbricks logo, customer logo         | `logo`, `formbricks-logo`, `client-logo`, `cardless-preview-logo` |
| Third-party brand marks                | `icons`                                                           |
| Celebration                            | `confetti`                                                        |

### Bound to one feature

Reuse these inside their feature; they are listed so that a second copy is never written.

| Feature                      | Components                                                                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Survey preview and rendering | `preview-survey`, `survey`, `theme-styling-preview-survey`, `media-background`, `reset-progress-button`, `stacked-cards-container`                                         |
| Survey styling editor        | `styling-appearance`, `styling-fields`, `styling-tabs`, `background-styling-card`, `card-styling-settings`, `card-arrangement-tabs`, `card-width-tabs`, `overlay-settings` |
| Survey editor                | `element-toggle-table`, `shuffle-option-select`, `decrement-quotas-checkbox`, `targeting-indicator`                                                                        |
| Response display             | `array-response`, `file-upload-response`, `picture-selection-response`, `ranking-response`, `rating-response`, `signature-response`, `response-badges`                     |
| Actions                      | `action-class-info`, `action-name-description-fields`, `code-action-form`, `no-code-action-form`                                                                           |
| Segments                     | `segment-title`, `load-segment-modal`, `save-as-new-segment-modal`, `confirm-delete-segment-modal`                                                                         |
| Session                      | `client-logout`                                                                                                                                                            |

## Survey UI

Question elements (`OpenText`, `SingleSelect`, `MultiSelect`, `Rating`, `NPS`, `Matrix`, `Ranking`,
`PictureSelect`, `DateElement`, `FileUpload`, `Signature`, `FormField`, `CTA`, `Consent`) and their parts
(`Button`, `Input`, `ElementHeader`, `ElementMedia`, `DropdownMenu`) are exported from
`packages/survey-ui/src/index.ts`. A new question type is a new element there, styled only through the
`--fb-*` custom properties so the customer's theme applies. App components never render inside a survey, and
survey components never render in app chrome.
