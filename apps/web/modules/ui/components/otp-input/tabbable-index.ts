/**
 * The one box of a one-time-code input that Tab reaches (a roving tabindex, WAI-ARIA APG): the first empty
 * box, or the last one when every box is filled. Tab and Shift+Tab then move past the input in one step,
 * so a keyboard user is never trapped walking six boxes to reach the controls after it (WCAG 2.1.2).
 */
export const getTabbableIndex = (valueItems: readonly string[]): number => {
  const firstEmptyIndex = valueItems.indexOf("");
  return firstEmptyIndex === -1 ? valueItems.length - 1 : firstEmptyIndex;
};
