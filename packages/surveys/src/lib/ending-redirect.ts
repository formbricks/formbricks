/**
 * Which endings have already auto-redirected, for one mounted ending card (ENG-6864).
 *
 * The card's redirect effect re-runs whenever its recall map changes, and the response ID can arrive
 * after the redirect already left with its fallback: a second navigation would hand the respondent to
 * the target twice. Keyed by ending id, because the card is not remounted when another ending takes
 * its place: that ending must still redirect, and one the card returns to must not. An ending counts
 * as redirected only once `redirect` reports a dispatched URL: a URL the safety check refuses until
 * the ID arrives (`https://#recall:responseId/fallback:#`) must still redirect when the ID makes it
 * valid.
 */
export const createEndingRedirects = () => {
  const redirectedEndingIds = new Set<string>();

  return {
    /** Runs `redirect` unless this ending already redirected; `redirect` returns whether it navigated. */
    redirectOnce(endingId: string, redirect: () => boolean): void {
      if (redirectedEndingIds.has(endingId)) return;
      if (redirect()) redirectedEndingIds.add(endingId);
    },
  };
};
