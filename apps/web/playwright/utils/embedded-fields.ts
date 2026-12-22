import { expect } from "@playwright/test";
import { Locator, Page } from "playwright";
import { clickUntilVisible } from "@/playwright/utils/click-until";

/**
 * Driving the editor's Embedded Data card (ENG-1851).
 *
 * Shared rather than per-spec: `survey-editor-embedded-fields.spec.ts` exercises the card itself and
 * `survey-logic.spec.ts` only needs two calculated fields on its way to the logic editor, and a second copy
 * of "open the card, open the dialog, pick a source" is exactly the duplication that goes stale when
 * the card changes.
 */

/** The source a field's value comes from, as the dialog's radios label it. */
type EmbeddedFieldSource = "Passed in" | "Calculated";

/**
 * The radio behind each source label. Clicked by id rather than by its text: the label and the span
 * inside it both read "Calculated", so a text locator is two elements and fails strict mode.
 */
const EMBEDDED_FIELD_SOURCE_IDS: Record<EmbeddedFieldSource, string> = {
  "Passed in": "embedded-field-source-ingested",
  Calculated: "embedded-field-source-computed",
};

/** The kind of value a field holds, as the dialog's Type list labels it. */
type EmbeddedFieldType = "Text" | "Number" | "True/false" | "Date";

/** The editor's left panel. Scoping to it keeps the live preview's copies of the same text out. */
export const editorPanel = (page: Page): Locator => page.getByRole("main");

/** The Embedded Data card's header, which folds and unfolds it (an `EditorPanel` toggle). */
export const embeddedDataCardTrigger = (page: Page): Locator =>
  editorPanel(page).locator("#embedded-data > h3 > button");

/**
 * Opens the Embedded Data card. Only one editor card is open at a time, so this is expressed as
 * "click until its content is on screen": the click is a toggle, and asserting on the content first
 * keeps it idempotent whichever card was open before.
 */
export const openEmbeddedDataCard = async (page: Page): Promise<void> => {
  const content = editorPanel(page).getByTestId("embedded-data-card-content");

  await clickUntilVisible(embeddedDataCardTrigger(page), content);
};

/** One field's row in the card, addressed by the name it renders. */
export const embeddedFieldRow = (page: Page, name: string): Locator =>
  editorPanel(page).getByTestId("embedded-field-row").filter({ hasText: name });

/** The open Add field / edit-field dialog. */
const embeddedFieldDialog = (page: Page): Locator => page.getByRole("dialog");

/**
 * Opens the card's one "Add field" control and switches to the create tab.
 *
 * Two steps because the card follows the Actions flow: one control opens a dialog whose first tab is
 * the workspace library, and declaring a field the survey owns is the second tab.
 */
const openCreateEmbeddedFieldTab = async (page: Page): Promise<Locator> => {
  await openEmbeddedDataCard(page);
  await editorPanel(page).getByRole("button", { name: "Add field", exact: true }).click();

  const dialog = embeddedFieldDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Create new field", exact: true }).click();
  await expect(dialog.getByTestId("embedded-field-name")).toBeVisible();
  return dialog;
};

/** Fills the dialog that is already open, without submitting it. */
const fillEmbeddedFieldDialog = async (
  page: Page,
  field: { name?: string; source?: EmbeddedFieldSource; type?: EmbeddedFieldType; defaultValue?: string }
): Promise<void> => {
  const dialog = embeddedFieldDialog(page);

  if (field.name !== undefined) await dialog.getByTestId("embedded-field-name").fill(field.name);
  // Absent when editing: the source and the address a field is stored under are fixed once set.
  if (field.source !== undefined) {
    await dialog.locator(`#${EMBEDDED_FIELD_SOURCE_IDS[field.source]}`).click();
  }
  if (field.type !== undefined) {
    await dialog.getByTestId("embedded-field-type").click();
    await page.getByRole("option", { name: field.type, exact: true }).click();
  }
  if (field.defaultValue !== undefined) {
    await dialog.getByTestId("embedded-field-default").fill(field.defaultValue);
  }
};

/** Declares a field the survey owns, and waits for its row to appear. */
export const addEmbeddedField = async (
  page: Page,
  field: { name: string; source: EmbeddedFieldSource; type?: EmbeddedFieldType; defaultValue?: string }
): Promise<void> => {
  await openCreateEmbeddedFieldTab(page);
  await fillEmbeddedFieldDialog(page, field);
  await embeddedFieldDialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(embeddedFieldRow(page, field.name)).toBeVisible();
};

/** Opens one row's menu and picks an action from it. */
const openEmbeddedFieldAction = async (page: Page, name: string, action: string): Promise<void> => {
  await openEmbeddedDataCard(page);
  await embeddedFieldRow(page, name)
    .getByRole("button", { name: /Open options/ })
    .click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
};

/** Edits a field through its row menu, and waits for the change to reach the card. */
export const editEmbeddedField = async (
  page: Page,
  name: string,
  patch: { name?: string; type?: EmbeddedFieldType; defaultValue?: string }
): Promise<void> => {
  await openEmbeddedFieldAction(page, name, "Edit");
  await fillEmbeddedFieldDialog(page, patch);
  await embeddedFieldDialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(embeddedFieldRow(page, patch.name ?? name)).toBeVisible();
};
