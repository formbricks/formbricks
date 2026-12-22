import { type Page } from "@playwright/test";

/**
 * Keyboard / assistive-technology gate for the rendered link survey.
 *
 * Covers the APG-aligned keyboard model of the survey player (ENG-1779):
 * - radio-scale elements (single-select / NPS): one Tab stop, arrow keys move
 *   focus WITHOUT selecting, Space/Enter select — so auto-progress can never
 *   fire while a keyboard user is still browsing the options;
 * - select dropdowns: ArrowDown moves from the embedded search input into the
 *   options in both variants (previously a focus trap);
 * - focus management: the new card's first control is focused after navigation,
 *   and the first invalid control is focused after a failed submit.
 *
 * …and the announcement half of that same failed submit (ENG-1292): the error a
 * sighted user sees must reach a screen-reader user too. axe cannot catch this —
 * a static scan has no way to know that a message which appears after an event
 * was never announced — so these assertions ARE the regression guard.
 *
 * Only what needs a real browser's focus and timing lives here. The attribute and
 * structure contracts (per-element-type error wiring, the "Other" box, the modal's
 * live regions, the language switcher's Escape, picture-selection roving) are
 * component tests in packages/surveys/src/components/general/.
 */

type I18n = { default: string };
export const i18nValue = (value: string): I18n => ({ default: value });
export const ENDING_HEADLINE = "Thanks, keyboard friend!";

// Off-screen stacked cards render a dummy copy of the nav button with tabindex="-1";
// only the current card's button is focusable.
export const navButton = (page: Page, name: string) =>
  page.getByRole("button", { name }).and(page.locator('[tabindex="0"]'));
