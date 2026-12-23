import type { TPopupView } from "./types";

/** How long a Pop-up waits for its images before it shows anyway (spec 6). */
export const POPUP_IMAGE_WAIT_MS = 3000;

/** Every image a Pop-up draws: Section photos and Image items, top to bottom. */
export const getPopupImageUrls = (view: TPopupView): string[] =>
  view.sections.flatMap(({ background, items }) => [
    ...(background.type === "photo" && background.url ? [background.url] : []),
    ...items.flatMap((item) => (item.type === "image" && item.url ? [item.url] : [])),
  ]);

/**
 * Loads a Pop-up's images into the browser's cache, so `renderPopup` right after it draws them at once
 * instead of letting the dialog grow as they arrive. Settles when every image has loaded or failed, or
 * after `timeoutMs` (3 seconds), whichever comes first; it never rejects; a broken image does not keep
 * the Pop-up away. The shell calls it (during the delay, when there is one) and shows the Pop-up after.
 */
export const loadPopupImages = (view: TPopupView, timeoutMs: number = POPUP_IMAGE_WAIT_MS): Promise<void> => {
  const urls = getPopupImageUrls(view);
  if (urls.length === 0) return Promise.resolve();
  return new Promise<void>((done) => {
    let pending = urls.length;
    const timer = setTimeout(done, timeoutMs);
    const settle = (): void => {
      pending -= 1;
      if (pending > 0) return;
      clearTimeout(timer);
      done();
    };
    for (const url of urls) {
      const image = new Image();
      image.onload = settle;
      image.onerror = settle;
      image.src = url;
    }
  });
};
