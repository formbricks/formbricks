import type { TRequestCookies } from "@/lib/request-scope/cookies";

/**
 * What `lib/request-scope/host.ts` is in the API server build. There is no framework to ask here: the
 * server opens a request scope around every handler, so reaching this module means code asked for the
 * request while none is being answered (a job, start-up code). That is a bug in the caller, and it
 * fails the same way the Next.js host does outside a request.
 */
const NO_REQUEST = "was called outside a request scope";

export const readHostRequestHeaders = (): Promise<Headers> =>
  Promise.reject(new Error(`getRequestHeaders ${NO_REQUEST}`));

export const readHostRequestCookies = (): Promise<TRequestCookies> =>
  Promise.reject(new Error(`getRequestCookies ${NO_REQUEST}`));

export const scheduleAfterHostResponse = (_task: () => unknown): void => {
  throw new Error(`afterResponse ${NO_REQUEST}`);
};

/**
 * Nothing to do: the API server renders no pages and holds no page cache. The pages a handler names
 * here are rendered per request by Next.js (they read the session), so Next.js keeps no copy of them
 * either, and the browser's copy is refreshed by the query invalidation that follows the request.
 */
export const revalidateHostPage = (_path: string): void => undefined;
