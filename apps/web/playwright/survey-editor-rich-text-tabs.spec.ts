import { type Page, expect } from "@playwright/test";
import type { LexicalEditor } from "lexical";
import { type Fixtures, test } from "./lib/fixtures";
import { gotoSurveyList } from "./lib/utils";
import { createSurveyFromScratch } from "./utils/helper";

/**
 * Tab behavior of the survey editor's rich text editor (ENG-1747).
 *
 * Regression: Tab always moved focus out of the Lexical editor, so nested lists
 * could not be created. The fix (ListTabIndentationPlugin) makes Tab indent and
 * Shift+Tab outdent only while the caret is inside a list item. Outside list
 * items Tab must keep its default behavior and move focus out of the editor —
 * a deliberate a11y requirement (no keyboard trap).
 *
 * A click on a link in the editor opens its popover, which must keep focus once the editor has
 * committed the click's selection (ENG-7920).
 *
 * All scenarios run in one test on the welcome card panel, which renders two rich text
 * editors: "Note*" (headline) and "Welcome message" (description).
 */

const openWelcomeCardPanel = async (page: Page): Promise<void> => {
  await expect(page.locator("#welcome-toggle")).toBeVisible();
  await page.getByText("Welcome Card").click();
  await page.locator("#welcome-toggle").check();
  await expect(page.locator('label:has-text("Welcome message")')).toBeVisible();

  // Enabling the card remounts the live preview's card. The editor preview doesn't
  // focus its cards on start (it would take focus from the field being typed in),
  // so wait for the welcome card's "Next" button to render and check it stays
  // unfocused. Stacked off-screen preview cards render dummy buttons with
  // tabindex="-1"; the real one is tabbable.
  const previewNext = page
    .locator("#formbricks-survey-container")
    .getByRole("button", { name: "Next", exact: true })
    .and(page.locator('[tabindex="0"]'));
  await expect(previewNext).toBeVisible({ timeout: 15000 });
  await expect(previewNext).not.toBeFocused();
};

/**
 * Same label -> container walk as fillRichTextEditor (utils/helper.ts); the
 * container also holds the editor's toolbar, whose icon buttons expose their
 * translated tooltip text as the accessible name ("Bulleted list" is
 * workspace.surveys.edit.bulleted_list in en-US.json).
 */
const editorField = (page: Page, labelText: string) => {
  const container = page.locator(`label:has-text("${labelText}")`).locator("..").locator("..");
  return {
    input: container.locator(".editor-input").first(),
    bulletListButton: container.getByRole("button", { name: "Bulleted list", exact: true }),
    insertLinkButton: container.getByRole("button", { name: "Insert link", exact: true }),
  };
};

const gotoFreshSurveyEditorWelcomeCard = async (page: Page, users: Fixtures["users"]): Promise<void> => {
  const user = await users.create();
  await user.login();
  await gotoSurveyList(page, user.workspaceId);
  await createSurveyFromScratch(page);
  await openWelcomeCardPanel(page);
};

const clearEditor = async (input: ReturnType<typeof editorField>["input"]): Promise<void> => {
  await input.click();
  await input.press("ControlOrMeta+a");
  await input.press("Backspace");
};

/** Deepest chain of nested lists in the editor: 1 for a flat list, 2 after one Tab, and so on. */
const listNestingDepth = async (input: ReturnType<typeof editorField>["input"]): Promise<number> =>
  input.evaluate((editor) => {
    const depthOf = (item: Element): number => {
      let depth = 0;
      for (let node = item.parentElement; node && node !== editor; node = node.parentElement) {
        if (node.tagName === "UL" || node.tagName === "OL") depth++;
      }
      return depth;
    };

    return Math.max(0, ...Array.from(editor.querySelectorAll("li"), depthOf));
  });

/**
 * The text the editor's committed selection covers, read from the Lexical editor Lexical keeps on its root
 * element. Committing an update is also when Lexical puts its selection in the page, so once this reads the
 * clicked link's text, that update has run.
 */
const committedSelectionText = async (
  input: ReturnType<typeof editorField>["input"]
): Promise<string | null> =>
  input.evaluate((root) => {
    const editorState = (
      root as HTMLElement & { __lexicalEditor?: LexicalEditor }
    ).__lexicalEditor?.getEditorState();
    if (!editorState) return null;
    return editorState.read(() => editorState._selection?.getTextContent() ?? "");
  });

test.describe("Survey editor rich text editor keyboard and links", () => {
  test("Tab indents list items and leaves plain text, and a click on a link opens its popover", async ({
    page,
    users,
  }) => {
    await gotoFreshSurveyEditorWelcomeCard(page, users);

    await test.step("Tab nests a bullet list item and Shift+Tab flattens it back", async () => {
      const { input, bulletListButton } = editorField(page, "Welcome message");

      // Turn the cleared editor's block into a bullet list via the toolbar
      // (the markdown "- " shortcut is not registered in this editor).
      await clearEditor(input);
      await bulletListButton.click();
      await expect(input.locator("ul > li")).toHaveCount(1);

      // Two sibling items; the caret ends up at the end of the second item.
      await input.pressSequentially("First item", { delay: 50 });
      await input.press("Enter");
      await input.pressSequentially("Second item", { delay: 50 });
      await expect(input.locator("ul > li")).toHaveCount(2);
      await expect(input.locator("li ul li")).toHaveCount(0);

      // Tab keeps focus in the editor and nests the second item (li > ul > li).
      await input.press("Tab");
      await expect(input).toBeFocused();
      await expect(input.locator("li ul li")).toHaveText("Second item");
      await expect(input.locator("li.fb-editor-nested-listitem")).toBeVisible();

      // Shift+Tab returns it to a single-level list.
      await input.press("Shift+Tab");
      await expect(input).toBeFocused();
      await expect(input.locator("li ul li")).toHaveCount(0);
      await expect(input.locator("ul > li")).toHaveText(["First item", "Second item"]);

      // Each further Tab nests one more level until MAX_INDENT (7 levels). Past the ceiling the
      // plugin still swallows the key, so focus stays in the editor instead of escaping mid-list.
      for (let press = 0; press < 10; press++) {
        await input.press("Tab");
      }
      await expect(input).toBeFocused();
      await expect.poll(() => listNestingDepth(input)).toBe(7);
    });

    await test.step("Tab in plain text moves focus out of the editor (no keyboard trap)", async () => {
      const { input: noteInput } = editorField(page, "Note*");

      // Caret sits in a plain paragraph, not a list item.
      await clearEditor(noteInput);
      await noteInput.pressSequentially("Plain text", { delay: 50 });
      await expect(noteInput.locator("li")).toHaveCount(0);
      await expect(noteInput).toBeFocused();

      // Tab must not be swallowed by the editor: focus leaves this contenteditable.
      // (It may legitimately land on the page's next tab stop, e.g. another field.)
      await noteInput.press("Tab");
      await expect(noteInput).not.toBeFocused();
      await expect.poll(() => noteInput.evaluate((el) => el.contains(document.activeElement))).toBe(false);
    });

    // A real browser, not jsdom: putting the clicked link's selection in the page focuses the editor in
    // Chrome, which closed a popover opened before it (ENG-7920). jsdom moves no focus there.
    await test.step("A click on a link opens its popover, which keeps focus, edits its text, and follows nothing", async () => {
      const { input, insertLinkButton } = editorField(page, "Welcome message");
      const url = "https://example.com/guide";

      await clearEditor(input);
      await input.pressSequentially("Read the guide", { delay: 50 });
      await input.press("ControlOrMeta+a");
      await insertLinkButton.click();
      const urlInput = page.getByPlaceholder("https://example.com");
      // The popover's "Text" field (a label other fields on the page share).
      const textInput = page.locator("#editor-link-text");
      // A new link from a selection: the Text field starts with the selected text.
      await expect(textInput).toHaveValue("Read the guide");
      await urlInput.fill(url);
      await urlInput.press("Enter");
      const link = input.locator(`a[href="${url}"]`);
      await expect(link).toHaveText("Read the guide");

      // Close the popover and put the caret outside the link, then click the link once.
      await input.press("End");
      await expect(urlInput).toBeHidden();
      const pageUrl = page.url();
      await link.click();

      await expect(urlInput).toBeFocused();
      await expect(urlInput).toHaveValue(url);
      await expect(textInput).toHaveValue("Read the guide");
      // Still open once the editor has committed the click's selection: putting that selection in the page
      // focused the editor, and the regression closed the popover a few milliseconds after it opened.
      await expect.poll(() => committedSelectionText(input)).toBe("Read the guide");
      await expect(urlInput).toBeFocused();
      expect(page.url()).toBe(pageUrl);
      expect(page.context().pages()).toHaveLength(1);

      // The Text field renames the link; the link stays selected after the save, and a click on it opens
      // the popover again (Chrome keeps that selection through the click).
      await textInput.fill("Read the handbook");
      await textInput.press("Enter");
      await expect(urlInput).toBeHidden();
      await expect(link).toHaveText("Read the handbook");
      await link.click();
      await expect(textInput).toHaveValue("Read the handbook");
      await urlInput.press("Escape");
      await expect(urlInput).toBeHidden();
    });
  });
});
