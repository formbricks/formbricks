/**
 * The path a request asks for, without the `BASE_PATH` the instance is served under. Route matching,
 * the authentication mode and rate-limit buckets are decided on this path.
 *
 * A handler's `request.url` never carries the base path: Next.js removes it before a route handler
 * runs, and any other server that calls a handler must do the same with `stripBasePath` (ADR 0131).
 * So this reads the URL as it is. Removing the base path here as well would remove it twice on an
 * instance whose base path is also the start of a route, such as `BASE_PATH=/api`.
 */
export const getRequestPathname = (request: Request): string => new URL(request.url).pathname;

/** The request's query parameters. */
export const getRequestSearchParams = (request: Request): URLSearchParams =>
  new URL(request.url).searchParams;

/**
 * Remove the base path from a path as it arrived on the wire. For the server that receives the
 * request, before it calls a handler; handlers themselves never call this.
 *
 * The base path is removed once, and only as a whole leading segment: under `/app`, `/app/api/v1`
 * becomes `/api/v1`, `/app` becomes `/`, and `/application` stays as it is.
 */
export const stripBasePath = (pathname: string, basePath: string): string => {
  if (!basePath) return pathname;
  if (pathname === basePath) return "/";
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : pathname;
};
