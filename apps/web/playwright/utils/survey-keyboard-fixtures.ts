import { type Page } from "@playwright/test";

export const ENDING_HEADLINE = "Thanks, keyboard friend!";

// Off-screen stacked cards render a dummy copy of the nav button with tabindex="-1";
// only the current card's button is focusable.
export const navButton = (page: Page, name: string) =>
  page.getByRole("button", { name }).and(page.locator('[tabindex="0"]'));
