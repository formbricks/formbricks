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
to `RAW_CONTROL_FILES` in `apps/web/oxlint.config.ts`. Icons come from
`lucide-react`; third-party brand marks from `icons`. A view has one primary (default-variant) button; the
destructive variant is for the confirm step of a delete, and the two AI variants are for actions that call a
model.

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

### Lists and tables

| Need                                                                     | Use                                                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| List page: search, filters, sort, column settings and the table under it | `table-toolbar` (`TableToolbar`, `ListTable`, `TableNoMatch`) |
| Settings list with fixed columns, loading skeleton and empty message     | `settings-table`                                              |
| Bare table markup for anything else                                      | `table`                                                       |
| Row selection column and bulk-action bar for a TanStack table            | `data-table`, `control-bar`                                   |
| Nothing to show yet                                                      | `empty-state`                                                 |
| Loading                                                                  | `skeleton`, `skeleton-loader`, `loading-spinner`              |
| CSV preview                                                              | `csv-table`                                                   |

### Actions and status

| Need                                | Use                                   |
| ----------------------------------- | ------------------------------------- |
| Any button, link styled as a button | `button`                              |
| Status word in a pill               | `badge`                               |
| Survey status dot or pill           | `survey-status-indicator`             |
| Copyable ID                         | `id-badge`                            |
| Response tag chip, tag picker       | `tag`, `tags-combobox`, `default-tag` |
| Data type of a field                | `data-type-badge`                     |
| Keyboard shortcut                   | `kbd`                                 |
| Person or user avatar               | `avatars`                             |
| Progress                            | `progress-bar`                        |
| AI mark, model activity             | `ai`                                  |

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
| Side panel                                                                      | `sheet`                                                                                                  |
| Anchored panel, menu                                                            | `popover`, `dropdown-menu`                                                                               |
| One button for a few variants of an action, each with icon tile and description | `action-menu-button`                                                                                     |
| Hint on hover; info icon with help text; full text of a truncated label         | `tooltip`, `info-tooltip`                                                                                |
| Inline message: info, warning, error, success                                   | `alert`                                                                                                  |
| Toast                                                                           | `react-hot-toast` (`toast.success`, `toast.error`); the mount is `toaster-client`                        |
| Error page body                                                                 | `error-component`                                                                                        |
| Feature behind a plan                                                           | `upgrade-prompt`                                                                                         |
| Banners for plan limits and storage setup                                       | `limits-reached-banner`, `pending-downgrade-banner`, `storage-not-configured-toast`, `no-mobile-overlay` |

### Text, code and brand

| Need                                   | Use                                                               |
| -------------------------------------- | ----------------------------------------------------------------- |
| Headings and prose                     | `typography`                                                      |
| Code snippet, highlighted search match | `code-block`, `highlighted-text`                                  |
| Email preview in a mail-client frame   | `email-preview-frame`                                             |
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
