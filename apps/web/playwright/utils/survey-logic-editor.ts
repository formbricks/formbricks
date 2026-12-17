import { expect } from "@playwright/test";
import { Page } from "playwright";

/**
 * Sets a Set value action's Expression switch to `on`, reading it first, so a step does what it says
 * whatever a new Set value starts as (that default has changed before: P73, P74).
 */
export const setExpressionMode = async (page: Page, actionIdx: number, on: boolean): Promise<void> => {
  const toggle = page.locator(`#action-${actionIdx}-formula-toggle`).first();
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
};

/**
 * Picks a condition's left operand, filtering the list before clicking it.
 *
 * This is the one combobox in the logic editor that also offers the reserved Embedded Data fields
 * (ENG-1840) on top of every question, variable and hidden field, and that list overflows the 400px
 * `CommandList`. A bare `getByRole("option").click()` then fails with "element is outside of the
 * viewport" however long Playwright scrolls and retries — the click never lands and the test dies on
 * its own timeout rather than on an assertion.
 *
 * Typing first is also what an author does with a list this long: the search box is `autoFocus`ed when
 * the popover opens, and cmdk matches items on their label (`keywords`), so the wanted row ends up at
 * the top. Only the left-operand picker needs this; the operator and action pickers are short and
 * carry no reserved entries.
 */
export const selectConditionLeftOperand = async (page: Page, conditionId: string, label: string) => {
  await page.locator(`#${conditionId}`).first().click();

  // The rule editor's field list (ENG-6969 T6) says what it searches.
  const search = page.getByPlaceholder("Search questions and fields", { exact: true });
  await expect(search).toBeVisible();
  await search.fill(label);

  await page.getByRole("option", { name: label }).first().click();
};

const formatVisibleMonth = (date: Date): string =>
  new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(date);

/**
 * Clicks a day in the calendar an already-open `DatePicker` popover shows.
 *
 * Navigates by month rather than assuming the target is on screen: picking "yesterday" on the first
 * of a month needs the previous one, which is the kind of two-days-a-month flake that reads as
 * random. The caller opens the popover, because what triggers it differs per surface.
 */
export const pickCalendarDay = async (page: Page, target: Date): Promise<void> => {
  const calendar = page.locator("[data-radix-popper-content-wrapper]").last().locator(".rdp-root");
  const targetMonthLabel = formatVisibleMonth(target);

  for (let attempt = 0; attempt < 12; attempt++) {
    const visibleMonthLabel = (await calendar.locator(".rdp-caption_label").textContent())?.trim();
    if (visibleMonthLabel?.includes(targetMonthLabel)) break;

    const showingLater = visibleMonthLabel ? new Date(`1 ${visibleMonthLabel}`) > target : false;
    await calendar.locator(showingLater ? ".rdp-button_previous" : ".rdp-button_next").click();
  }

  // `:not(.rdp-outside)` matters where the grid pads with the neighbouring months' days: a bare
  // day-number match would otherwise hit the same number in the wrong month.
  await calendar
    .locator(".rdp-day:not(.rdp-outside) .rdp-day_button:not([disabled])")
    .filter({ hasText: new RegExp(`^${target.getDate().toString()}$`) })
    .click();
};

/**
 * Sets the date a logic condition compares against.
 *
 * A date condition's right-hand side is a `DatePicker`, not a text input (ENG-1853) — the editor
 * never renders a raw date input — so the day is chosen from the calendar its trigger opens. The
 * trigger sits beside the combobox carrying the condition's id.
 */
export const setConditionDate = async (page: Page, conditionId: string, target: Date): Promise<void> => {
  await page.locator(`#${conditionId}`).locator("..").getByRole("button").first().click();
  await pickCalendarDay(page, target);
};

/**
 * Adds a rule to block `blockNumber` (1-based) on the Flow tab, where logic lives since ENG-6929, and
 * waits for its editor: a "Jump to" rule with a condition on the block's first question, as "Add logic"
 * on the block card used to start one. Only the new rule's editor is open, so its ids
 * (`condition-0-0-…`, `action-0-…`) are the ones the steps after it fill in.
 */
export const addFlowRule = async (page: Page, blockNumber: number): Promise<void> => {
  // The Flow tab opens with every block collapsed; a block's Add logic shows once it is open.
  const expand = page.getByRole("button", { name: "Expand", exact: true });
  if (await expand.isVisible()) await expand.click();
  await page
    .locator('[id^="flow-add-logic-"]:not([id="flow-add-logic-start"])')
    .nth(blockNumber - 1)
    .click();
  await page.getByRole("menuitem", { name: "Jump to", exact: true }).click();
  await expect(page.locator("#condition-0-0-conditionValue")).toBeVisible();
};
