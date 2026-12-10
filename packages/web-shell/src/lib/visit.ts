import type { TVisitEvent } from "@formbricks/sdk-core/web";

/**
 * The page changes the visit counts, moved from the old JS Core's `lib/visit/visit-tracking.ts`. The
 * rules of what counts are SDK Core's; it ignores these until `setup()` has counted the first page.
 *
 * Added before the shell's other page listeners: listeners run in the order they were added, so a
 * `pushState` reaches the visit before it can fire a page-view trigger, and the trigger sees the page it
 * fired on. Never removed: `pagehide` banks the page's time, and a page restored from the back/forward
 * cache must still count.
 */

let onVisitEvent: ((event: TVisitEvent) => void) | null = null;

const onNavigation = (): void => onVisitEvent?.("navigation");
const onPathReplace = (): void => onVisitEvent?.("replace");
const onPageHide = (): void => onVisitEvent?.("hide");
// A page restored from the back/forward cache runs no scripts and no `setup()`, so this is the only place
// it gets counted. A normal load also fires `pageshow`, with `persisted: false`.
const onPageShow = (event: PageTransitionEvent): void => {
  if (event.persisted) onVisitEvent?.("restore");
};

export const addVisitListeners = (report: (event: TVisitEvent) => void): void => {
  if (onVisitEvent) return;
  onVisitEvent = report;
  // `pushstate` / `replacestate` are dispatched by the shell's own history patch (`lib/page.ts`).
  window.addEventListener("pushstate", onNavigation);
  window.addEventListener("popstate", onNavigation);
  window.addEventListener("replacestate", onPathReplace);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", onPageHide);
};
