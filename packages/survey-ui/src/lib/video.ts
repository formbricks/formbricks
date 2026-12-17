import { extractYoutubeId } from "./youtube-id";

export const checkForYoutubeUrl = (url: string): boolean => {
  try {
    const youtubeUrl = new URL(url);

    if (youtubeUrl.protocol !== "https:") return false;

    const youtubeDomains = [
      "www.youtube.com",
      "www.youtu.be",
      "www.youtube-nocookie.com",
      "youtube.com",
      "youtu.be",
      "youtube-nocookie.com",
    ];
    const hostname = youtubeUrl.hostname;

    return youtubeDomains.includes(hostname);
  } catch {
    // invalid URL
    return false;
  }
};

export const checkForVimeoUrl = (url: string): boolean => {
  try {
    const vimeoUrl = new URL(url);

    if (vimeoUrl.protocol !== "https:") return false;

    const vimeoDomains = ["www.vimeo.com", "vimeo.com", "player.vimeo.com"];
    const hostname = vimeoUrl.hostname;

    return vimeoDomains.includes(hostname);
  } catch {
    // invalid URL
    return false;
  }
};

export const checkForLoomUrl = (url: string): boolean => {
  try {
    const loomUrl = new URL(url);

    if (loomUrl.protocol !== "https:") return false;

    const loomDomains = ["www.loom.com", "loom.com"];
    const hostname = loomUrl.hostname;

    return loomDomains.includes(hostname);
  } catch {
    // invalid URL
    return false;
  }
};

const extractVimeoId = (url: string): string | null => {
  const regExp = /vimeo\.com\/(?:video\/)?(?<videoId>\d+)/;
  const match = regExp.exec(url);

  return match?.groups?.videoId ?? null;
};

const extractLoomId = (url: string): string | null => {
  const regExp = /loom\.com\/(?:share|embed)\/(?<videoId>[a-zA-Z0-9]+)/;
  const match = regExp.exec(url);

  return match?.groups?.videoId ?? null;
};

// Always convert a given URL into its embed form if supported.
export const convertToEmbedUrl = (url: string): string | undefined => {
  // YouTube
  if (checkForYoutubeUrl(url)) {
    const videoId = extractYoutubeId(url);
    if (videoId) {
      return `https://www.youtube.com/embed/${videoId}`;
    }
  }

  // Vimeo
  if (checkForVimeoUrl(url)) {
    const videoId = extractVimeoId(url);
    if (videoId) {
      return `https://player.vimeo.com/video/${videoId}`;
    }
  }

  // Loom
  if (checkForLoomUrl(url)) {
    const videoId = extractLoomId(url);
    if (videoId) {
      return `https://www.loom.com/embed/${videoId}`;
    }
  }

  // If no supported platform found, return undefined
  return undefined;
};

/**
 * True when a stored media URL is safe to put in an `href`/`src`.
 *
 * `ZStorageUrl` now rejects non-http(s) schemes, but the renderer must not depend on that alone: it is
 * handed survey JSON from the API, and rows written before that validation landed can still carry a
 * `javascript:` or `data:` URL, which executes on click from an anchor `href`.
 */
export const isSafeMediaUrl = (url: string): boolean => {
  // One leading slash, not followed by another slash or a backslash: that is a same-origin relative
  // path. `//host` is protocol-relative and `/\host` is normalized to it by browsers, so both resolve
  // cross-origin and must not be waved through as "relative".
  if (/^\/(?![/\\])/.test(url)) return true; // relative storage path
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

/**
 * The iframe `src` for a supported video URL, with the platform's player chrome turned off, or `undefined`
 * for anything else.
 *
 * Only the three supported platforms may reach the iframe, and only as the normalized embed URL that
 * convertToEmbedUrl builds from a hardcoded origin plus an extracted id. Returning `videoUrl` unchanged for
 * anything else put an arbitrary attacker-chosen URL into `<iframe src>` — a `javascript:`/`data:` payload,
 * or a phishing page framed inside a survey on the customer's site.
 */
export const getVideoUrlWithParams = (videoUrl: string): string | undefined => {
  const embedUrl = convertToEmbedUrl(videoUrl);
  if (!embedUrl) return undefined;

  if (checkForYoutubeUrl(videoUrl)) return embedUrl.concat("?controls=0");
  if (checkForVimeoUrl(videoUrl))
    return embedUrl.concat(
      "?title=false&transcript=false&speed=false&quality_selector=false&progress_bar=false&pip=false&fullscreen=false&cc=false&chromecast=false"
    );
  if (checkForLoomUrl(videoUrl))
    return embedUrl.concat("?hide_share=true&hideEmbedTopBar=true&hide_title=true");
  return undefined;
};

/** Validated media URL, or `undefined` when it must not reach a `src`/`href`. */
export const asSafeMediaUrl = (url: string | undefined): string | undefined =>
  url && isSafeMediaUrl(url) ? url : undefined;
