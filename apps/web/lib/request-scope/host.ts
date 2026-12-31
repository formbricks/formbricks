import { headers } from "next/headers";
import { after } from "next/server";

/**
 * The server that is handling the current request, for code that runs with no request scope open:
 * pages, and route handlers that have no API wrapper. Today the only host is Next.js.
 *
 * This is the one module through which API code reaches the Next.js request APIs, so that a build
 * without Next.js has a single module to replace (ADR 0131).
 */

/** The current request's headers. Rejects outside a request. */
export const readHostRequestHeaders = (): Promise<Headers> => headers();

/** Run `task` once the response has been sent. Throws outside a request. */
export const scheduleAfterHostResponse = (task: () => unknown): void => {
  after(task);
};
