import { expect } from "@playwright/test";
import { Locator, Page } from "playwright";
import { clickUntil } from "@/playwright/utils/click-until";

/**
 * Wait for the previous interaction to reach the survey state, then for a frame after it.
 *
 * `ElementFormInput` pushes edits upstream through `debounce(handleUpdate, 100)`
 * (apps/web/modules/survey/components/element-form-input/index.tsx), and the editor's add handlers
 * (`handleAddLabel`, `updateChoice`, `addElement`, the "Add description"/"Add “Other”" buttons) each
 * build their payload from the `element`/`survey` prop of the render they were created in. A
 * structural click that lands before that debounce has fired writes a stale array back and silently
 * drops the edit — what the spec-wide `slowMo: 150` was really paying for.
 *
 * Order matters: the sleep clears the 100ms debounce, and the two animation frames then confirm the
 * resulting commit has painted. Frames first would resolve at ~16/32ms — before the debounce had
 * even run — and guarantee nothing. Cost is ~180ms at each of the ~40 structural seams, against
 * 150ms on every one of the spec's 726 actions.
 */
const RENDER_SETTLE_MS = 150;

const flushRender = async (page: Page): Promise<void> => {
  await page.evaluate(async (settleMs) => {
    // Sequential awaits rather than nested callbacks: the callback form stacked six functions deep,
    // and the order it encoded — sleep, then two frames — is what the doc comment above requires.
    const nextFrame = (): Promise<unknown> => new Promise((resolve) => requestAnimationFrame(resolve));

    await new Promise((resolve) => setTimeout(resolve, settleMs));
    await nextFrame();
    await nextFrame();
  }, RENDER_SETTLE_MS);
};

/**
 * Helper function to fill content into a rich text editor (contenteditable div).
 * The rich text editor uses a contenteditable div with class "editor-input" instead of a regular input.
 *
 * @param page - Playwright Page object
 * @param labelText - The label text to find the editor (e.g., "Note*", "Description")
 * @param content - The text content to fill into the editor
 */
export const fillRichTextEditor = async (page: Page, labelText: string, content: string): Promise<void> => {
  // Find the editor by locating the label and then finding the .editor-input within the same form group
  const label = page.locator(`label:has-text("${labelText}")`);
  const editorContainer = label.locator("..").locator("..");
  const editor = editorContainer.locator(".editor-input").first();

  // Waiting for the editor before touching it is what lets this run without a global `slowMo`: the
  // element card mounts its form asynchronously after an element is added, so an unguarded action
  // used to resolve against the outgoing render and fail as a detached node.
  await expect(editor).toBeVisible();
  // `fill` on the contenteditable, not `pressSequentially`. One `insertText` replaces the whole
  // value, where per-key typing raced Lexical's own re-render and truncated the text ("Picture
  // Select Question" landing as "Picture S") unless every keystroke was paced by `slowMo`.
  //
  // Repeated until the value survives a render: Lexical loads the element's stored text after the
  // editor mounts, and a fill that lands before that load is overwritten by it — the editor then
  // still reads "What would you like to know?". The assertion after the settle, not a delay, is what
  // keeps the caller's next action off a mid-render tree.
  await expect(async () => {
    await editor.fill(content);
    await flushRender(page);
    await expect(editor).toHaveText(content, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
};

/**
 * Fill a plain text translation in the Manage Translations modal.
 * Targets the row by data-testid which includes the translation path.
 */
export const fillModalTranslation = async (page: Page, path: string, text: string): Promise<void> => {
  const row = page.locator(`[data-testid="translation-row-${path}"]`);
  await row.scrollIntoViewIfNeeded();
  const input = row.locator("input");
  await input.fill(text);
};

/**
 * Fill a rich text translation in the Manage Translations modal.
 */
export const fillModalRichTranslation = async (page: Page, path: string, text: string): Promise<void> => {
  const row = page.locator(`[data-testid="translation-row-${path}"]`);
  await row.scrollIntoViewIfNeeded();
  const editor = row.locator(".editor-input").first();
  await expect(editor).toBeVisible();
  await editor.fill(text);
  await expect(editor).toHaveText(text);
};

/** Reveal an element's description field. Structural, so the pending edit is flushed first. */
export const addDescription = async (page: Page, options: { exact?: boolean } = {}) => {
  await flushRender(page);
  await page.getByRole("button", { name: "Add description", exact: options.exact ?? false }).click();
  await expect(page.locator('label:has-text("Description")').first()).toBeVisible();
};

/** Append the "Other" choice to a select element. Structural, so flush first. */
export const addOtherChoice = async (page: Page) => {
  await flushRender(page);
  await page.getByRole("button", { name: "Add “Other”", exact: true }).click();
  await expect(page.getByPlaceholder("Other", { exact: true })).toBeVisible();
};

/**
 * Add an element to the survey via the editor's "Add Block" collapsible.
 *
 * Every step asserts the state it depends on, which is what replaced the spec-wide `slowMo: 150`:
 * the collapsible animates open and shut (`animate-collapsible-down`/`-up`) while the new element
 * card mounts, so an unguarded "click trigger, click type" pair raced the animation and the React
 * commit, and failed with "element detached from the DOM".
 */
export const addElement = async (page: Page, elementType: string, options: { exact?: boolean } = {}) => {
  const trigger = page.getByTestId("add-element-trigger");

  // The add rebuilds the element list from the current render — let the previous edit commit first.
  await flushRender(page);
  await expect(trigger).toBeVisible();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();

  // Radix flips `data-state` on the trigger, so this waits for the panel to be open rather than
  // for a timeout to expire.
  await expect(trigger).toHaveAttribute("data-state", "open");

  // Scoped to the picker panel: the editor renders a card per existing element plus its settings, so
  // an unscoped non-exact name ("Date", "Rating") can match several buttons late in a build and fail
  // strict mode.
  const option = page
    .getByTestId("add-element-picker")
    .getByRole("button", { name: elementType, exact: options.exact ?? false });
  await expect(option).toBeVisible();
  // The picker is a two-column grid that overflows on shorter viewports (e.g. "Matrix").
  await option.scrollIntoViewIfNeeded();

  // The picker closes itself from `handleAddElement`, so a collapsed trigger is the signal that the
  // element was committed and the new card is rendering. A click that lands while the panel is still
  // animating open can be lost, so it is retried until the trigger collapses; the panel closes in the
  // same commit as the add, so a retry can never add the element twice.
  await clickUntil(
    option,
    async () => (await trigger.getAttribute("data-state")) === "closed",
    () => expect(trigger).toHaveAttribute("data-state", "closed")
  );
};

/**
 * The editor's live preview, which renders from the committed survey state.
 *
 * The label inputs keep their own local state, so an input can still show text that the survey no
 * longer holds — exactly what happens when a later edit overwrites an earlier one from a stale
 * array. Asserting against the preview is therefore the only reliable proof that an edit landed.
 */
const surveyPreview = (page: Page): Locator => page.locator("#survey-preview");

/**
 * Fill a list of label inputs until every value is present in the live preview at the same time.
 *
 * `updateChoice`/`updateMatrixLabel` rebuild their whole array from the props of the render they
 * were created in, so two quick edits overwrite each other — filling "Option 2" reverts "Option 1"
 * to "". Re-filling whatever the preview is still missing converges on the intended state without
 * pacing every action, which is what the spec-wide `slowMo: 150` used to do.
 */
const fillLabelsUntilCommitted = async (
  page: Page,
  values: string[],
  fieldFor: (index: number) => Locator
): Promise<void> => {
  const preview = surveyPreview(page);

  await expect(async () => {
    for (const [index, value] of values.entries()) {
      const field = fieldFor(index);
      if ((await field.inputValue()) !== value) {
        await expect(field).toBeEditable();
        await field.fill(value);
        await flushRender(page);
      }
    }

    for (const value of values) {
      await expect(preview.getByText(value, { exact: true }).first()).toBeVisible({ timeout: 2000 });
    }
  }).toPass({ timeout: 60000 });
};

/**
 * Click "Add row"/"Add column" until the matrix has `total` labels.
 *
 * One click per pass, each verified by the count growing by exactly one. Waiting for the *final*
 * count instead would burn the whole timeout on every intermediate pass, and could not keep its
 * promise not to overshoot: if a commit outlasted the wait, the next pass would still read the
 * pre-click count and click again, pushing the list past `total` with no way back.
 */
export const ensureMatrixLabelCount = async (page: Page, type: "row" | "column", total: number) => {
  const labels = page.locator(`input[id^="${type}-"]`);
  const addButton = page.getByRole("button", { name: type === "row" ? "Add row" : "Add column" });

  // One label per iteration, each add retried against its own target count. Driving the loop from
  // the outside is what keeps it honest: a `toPass` that merely "added one" reports success and
  // stops, and a `toPass` waiting for `total` burns its whole budget on every intermediate pass.
  for (let count = await labels.count(); count < total; count++) {
    const target = count + 1;

    await expect(async () => {
      if ((await labels.count()) < target) {
        await flushRender(page);
        await expect(addButton).toBeEnabled();
        await addButton.click();
      }
      await expect(labels).toHaveCount(target, { timeout: 2000 });
    }).toPass({ timeout: 20000 });
  }

  await expect(labels).toHaveCount(total);
};

/** Add every matrix label, then fill them — see fillLabelsUntilCommitted for the ordering reason. */
export const fillMatrixLabels = async (page: Page, type: "row" | "column", values: string[]) => {
  await ensureMatrixLabelCount(page, type, values.length);
  await fillLabelsUntilCommitted(page, values, (index) => page.locator(`#${type}-${index}`));
};

/**
 * Click until the choice list holds `total` inputs, one added per pass.
 *
 * Two different controls, because the forms disagree: the ranking form renders a single "Add option"
 * button (ranking-element-form.tsx), while the multiple-choice forms only offer the per-row
 * "Add choice below" icon (element-option-choice.tsx). Whichever exists is used, so this works for
 * select and ranking elements alike — with the select presets currently matching the fixtures, the
 * select path would otherwise only be exercised the day a fixture grew an option.
 */
export const ensureChoiceCount = async (page: Page, total: number) => {
  // Counting by placeholder, not by `id^="choice-"`: the "Other" and "None of the above" choices
  // share that id prefix, so an id-based count would never match the number of real options.
  const choices = page.locator('input[placeholder^="Option "]');
  const addOption = page.getByRole("button", { name: "Add option" });
  const addChoiceBelow = page.getByRole("button", { name: "Add choice below" });

  // One choice per iteration, each add retried against its own target count — see
  // ensureMatrixLabelCount for why the loop lives outside the retry.
  for (let count = await choices.count(); count < total; count++) {
    const target = count + 1;

    await expect(async () => {
      if ((await choices.count()) < target) {
        await flushRender(page);

        if (await addOption.count()) {
          await expect(addOption).toBeEnabled();
          await addOption.click();
        } else {
          const lastRowAdd = addChoiceBelow.last();
          await expect(lastRowAdd).toBeEnabled();
          await lastRowAdd.click();
        }
      }
      await expect(choices).toHaveCount(target, { timeout: 2000 });
    }).toPass({ timeout: 20000 });
  }

  await expect(choices).toHaveCount(total);
};

/** Add every choice, then fill them — see fillLabelsUntilCommitted for the ordering reason. */
export const fillChoiceOptions = async (page: Page, values: string[]) => {
  await ensureChoiceCount(page, values.length);
  await fillLabelsUntilCommitted(page, values, (index) => page.getByPlaceholder(`Option ${index + 1}`));
};
