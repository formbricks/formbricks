import { NEXT_BASE_PATH } from "@/lib/env-client";

/**
 * The path a request asks for, without the `BASE_PATH` the instance is served under: what
 * `request.nextUrl.pathname` gives in Next.js. Route matching, authentication mode and rate-limit
 * buckets are decided on this path, so every server must compute it the same way (ADR 0131).
 *
 * The base path is removed only as a whole leading segment: under `/app`, `/app/api/v1` becomes
 * `/api/v1`, and `/application` stays as it is.
 */
export const getRequestPathname = (request: Request, basePath: string = NEXT_BASE_PATH): string => {
  const { pathname } = new URL(request.url);
  if (!basePath) return pathname;
  if (pathname === basePath) return "/";
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : pathname;
};

/** The request's query parameters. */
export const getRequestSearchParams = (request: Request): URLSearchParams =>
  new URL(request.url).searchParams;
