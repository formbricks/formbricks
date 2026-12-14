# Translations come back as a visible workbook, not the survey export

Survey translations get their own Excel workbook (ENG-4009), separate from the survey Excel export ([ADR-0027](0027-excel-export-comes-back-by-id.md)). One visible `Locator` column names every text by the ids of what holds it (`survey > elements[open] > headline`, `survey > elements[single] > choices[no] > label`), then one column per survey language, the default marked `— default`. The workbook has no hidden columns or cells: a translator can open it in another spreadsheet tool, add a language column with a header such as `Arabic (ar-SA)`, and bring it back. A visible optional `Info` sheet carries the survey id and the language list for validation; the import still works when it is removed.

The upload is parsed server-side in the import's upload worker, under the same zip, XML and sheet limits as a survey import, and its rich-text cells are sanitized before they reach the editor. The client matches locators to the editor's `localSurvey`, shows a preview, and applies the changes to that unsaved copy; Save stores them. The default-language column is reference text. Editing it is a source-text change that the preview applies only when the user ticks "Also update the source text", off by default. If the survey's default language changed since the download, the translations still apply; source-text changes are skipped and the preview says so.

A language column that is not on the survey adds the language, enabled; when the workspace lacks it, a user with `workspace.manage` creates it at Apply, and everyone else has that column skipped and reported. A column with no text adds nothing. A language removed from the survey comes back if its column is still in the file, and the preview says so. The file is additive: an empty cell, a removed cell and a removed row all leave the survey as it is. The published lock still applies: a locked option text is skipped and reported, never silently written.

## Considered Options

- **Reuse the survey Excel export and its hidden `formbricks` meta sheet**: its cells are flattened to plain text and its rows add questions and options, which a translator's file must not do; a translations file needs the stored HTML and must not change structure. Rejected.
- **Keep a hidden per-row key or meta sheet**: a translator who re-saves the file in another tool can lose hidden parts; the visible locator is the contract, and the optional Info sheet is only a check. Rejected.
- **Use array indices in the locator**: reordering a survey would move a row to another text; ids are stable across reordering. Rejected.
- **Block default-language edits entirely**: the source text is the most useful text to correct in the same pass; an opt-in checkbox keeps it safe without a second file. Rejected.
- **Apply the preview and save in one step**: it would persist a translator's file without the editor's Save and its published-lock checks; the result must land in the editor like Translate with AI. Rejected.

## Consequences

- The survey import rejects a translations workbook with a message pointing at the survey editor's Language tab, and the translations upload rejects a survey export; neither spends an AI call on the other's file.
- New languages are enabled, so a partially filled new language blocks publishing until every required text has a translation; the preview says so. Draft autosave can still store the partial draft.
- Creating a workspace language at Apply is persisted even if the user discards the survey edits; the preview names that side effect.
- The file is bounded by the import limits (15 MiB, 50,000 rows × 100 columns, 32,767 characters a cell, 4,063,232 characters across all its cells), and the workbook's cells are text cells, never formulas.
- The sheet must stay first or keep the name `Translations`: the upload worker parses the first sheet and the sheets it knows by name. A sheet that is both renamed and moved is reported as missing rather than searched for.
- The `Locator` grammar and the `Info` sheet layout are versioned with the file; a newer format is read with a warning, because the visible headers are the contract rather than the version number.
- If the survey's default language changed since download, the translator's other-language cells still apply; the file's source cells are skipped and the preview says so, because they are no longer the survey's source text.
