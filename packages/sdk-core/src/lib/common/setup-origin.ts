/**
 * The scheme, host and port of an app URL, without `URL` (not in the runtime baseline). A default port is
 * dropped, as `URL` would: `https://x:443` is `https://x`.
 */
const originOf = (appUrl: string): string =>
  (/^[^:/?#]+:\/\/[^/?#]*/.exec(appUrl)?.[0] ?? appUrl)
    .toLowerCase()
    .replace(/^(https:.*):443$|^(http:.*):80$/, "$1$2");

/** The origin of the first setup this SDK Core ran, set up or not. A new run starts a new SDK Core. */
let firstOrigin: string | null = null;

export const noteFirstOrigin = (appUrl: string): void => {
  firstOrigin ??= originOf(appUrl);
};

/** Whether this app URL is on the first setup's server; with none yet, any is. */
export const isFirstServer = (appUrl: string | undefined): boolean =>
  firstOrigin === null || !appUrl || originOf(appUrl) === firstOrigin;
