import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { IncomingMessage, ServerResponse } from "node:http";
import { runWithRequestScope } from "@/lib/request-scope";
import { stripBasePath } from "@/lib/request-scope/path";
import {
  discardUnreadBody,
  isDeclaredBodyTooLarge,
  isRequestBodyTooLarge,
  sendBodyTooLarge,
  sendWebResponse,
  toWebHeaders,
  toWebRequest,
} from "./bridge";
import { isCanonicalPath } from "./canonical-path";
import type { TRouteGroup } from "./config";
import { toControlFlowResponse } from "./control-flow";
import { type TCookieReader, createCookieJar } from "./cookie-jar";
import type { TUpstream } from "./next-upstream";
import { applyApiRewrites, findApiRedirect, getConfiguredResponseHeaders } from "./response-rules";
import {
  HTTP_METHODS,
  type TRouteDefinition,
  type TRouteModule,
  getRouteGroup,
  resolveMethod,
  toRouteParams,
} from "./route-table";

/** The largest upload a route accepts is 1 GiB; nothing legitimate is larger than this. */
export const REQUEST_BODY_LIMIT_BYTES = 1024 * 1024 * 1024 + 16 * 1024 * 1024;

export type TMountedRoute = TRouteDefinition & { load: () => Promise<TRouteModule> };

export type TApiAppOptions = {
  /** The routes of the groups this server answers. Every other request goes to Next.js. */
  routes: TMountedRoute[];
  groups: ReadonlySet<TRouteGroup>;
  /** The base path the application is served under, or "" for none. */
  basePath: string;
  /** Host and port a handler sees in `request.url`, as Next.js builds it from where it listens. */
  listenHost: string;
  listenPort: number;
  upstream: Pick<TUpstream, "forward">;
  /** Whether the server may be sent traffic: Next.js is up and shutdown has not begun. */
  isReady: () => boolean;
  /** Writes the request id, start time and client address on the headers a handler will read. */
  stampRequestHeaders: (headers: Headers) => void;
  /** Whether a path may be answered on the domain the request came to. */
  isAllowedForDomain: (path: string, headers: Headers) => boolean;
  /**
   * The headers the front of the application puts on every response it lets through: the content
   * security policy of the request. Proxy sets them in a single-process container.
   */
  getPolicyHeaders: (path: string, cookies: TCookieReader) => [name: string, value: string][];
  onHandlerError: (error: unknown, request: Request) => void;
  onAfterTaskError: (error: unknown) => void;
  bodyLimitBytes?: number;
  keepAliveTimeoutMs?: number;
};

/** A path no route has: the request goes to Next.js with its original URL. */
const UNROUTED = "/__unrouted__";

const ORIGINAL_URL = new WeakMap<IncomingMessage, string>();

const splitUrl = (url: string): { path: string; search: string } => {
  const index = url.indexOf("?");
  return index === -1 ? { path: url, search: "" } : { path: url.slice(0, index), search: url.slice(index) };
};

/** The path below the base path, or null when the request is not under it. */
const belowBasePath = (path: string, basePath: string): string | null => {
  if (basePath === "") return path;
  if (path !== basePath && !path.startsWith(`${basePath}/`)) return null;
  return stripBasePath(path, basePath);
};

// Next.js sets these from the connection when a proxy in front has not (base-server `x-forwarded-*`).
const fillForwardedHeaders = (headers: Headers, request: IncomingMessage, port: number): void => {
  const host = headers.get("host");
  if (!headers.has("x-forwarded-host") && host !== null) headers.set("x-forwarded-host", host);
  if (!headers.has("x-forwarded-port")) headers.set("x-forwarded-port", port.toString());
  if (!headers.has("x-forwarded-proto")) headers.set("x-forwarded-proto", "http");
  const remoteAddress = request.socket.remoteAddress;
  if (!headers.has("x-forwarded-for") && remoteAddress) headers.set("x-forwarded-for", remoteAddress);
};

/**
 * The API server: the front door of the container in split mode (ADR 0130). It answers the mounted
 * route groups with the same handler modules the Next.js route files export, through the bridge, and
 * hands everything else to Next.js.
 */
/**
 * Next.js puts this on every App Router response (`base-server` `setVaryHeader`), route handlers
 * included, before the handler's own. A cache between the client and the container keys on it, so the
 * API server sends the same.
 */
const NEXT_VARY = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch";
const addNextVary = (headers: Headers): void => {
  const own = headers.get("vary");
  headers.set("vary", own ? `${NEXT_VARY}, ${own}` : NEXT_VARY);
};

export const createApiApp = async (options: TApiAppOptions): Promise<FastifyInstance> => {
  const bodyLimitBytes = options.bodyLimitBytes ?? REQUEST_BODY_LIMIT_BYTES;
  const pendingAfterTasks = new Set<Promise<void>>();
  const lifecycle = { draining: false };

  const app = Fastify({
    // Bodies are streamed to the handler by the bridge; Fastify never reads one.
    // Node's own default, which is what Next.js has in single mode; Fastify's is 72 seconds.
    keepAliveTimeout: options.keepAliveTimeoutMs ?? 5000,
    // On close: finish the requests in flight, close connections that are idle.
    forceCloseConnections: "idle",
    return503OnClosing: false,
    exposeHeadRoutes: false,
    routerOptions: {
      caseSensitive: true,
      ignoreTrailingSlash: false,
      ignoreDuplicateSlashes: false,
      maxParamLength: 2048,
    },
    // Routing uses the path below the base path, after rewrites. The untouched URL is kept for Next.js.
    rewriteUrl: (request) => {
      const url = request.url ?? "/";
      ORIGINAL_URL.set(request, url);
      const { path, search } = splitUrl(url);
      // A path the two routers could read differently is Next.js's to answer (see canonical-path.ts).
      if (!isCanonicalPath(path)) return UNROUTED;
      const below = belowBasePath(path, options.basePath);
      // Not under the base path: no route may match, and Next.js answers as it always has.
      if (below === null) return UNROUTED;
      // Next.js redirects a trailing slash to the path without it, and still does: it gets the request.
      if (below.length > 1 && below.endsWith("/")) return UNROUTED;
      return `${applyApiRewrites(below)}${search}`;
    },
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", (_request, _payload, done) => {
    done(null);
  });

  const forwardToNext = (request: FastifyRequest, reply: FastifyReply): void => {
    reply.hijack();
    request.raw.url = ORIGINAL_URL.get(request.raw) ?? request.raw.url;
    if (lifecycle.draining) reply.raw.shouldKeepAlive = false;
    options.upstream.forward(request.raw, reply.raw);
  };

  const runAfterTasks = (tasks: (() => unknown)[], response: ServerResponse): void => {
    if (tasks.length === 0) return;
    const run = async () => {
      for (const task of tasks) {
        try {
          await task();
        } catch (error) {
          options.onAfterTaskError(error);
        }
      }
    };
    const start = () => {
      const pending = run().finally(() => pendingAfterTasks.delete(pending));
      pendingAfterTasks.add(pending);
    };
    if (response.writableEnded || response.destroyed) start();
    else response.once("close", start);
  };

  // Next.js applies the configured headers first and Proxy's after them, so Proxy's win.
  const getResponseHeaders = async (path: string, policyHeaders: [string, string][]): Promise<Headers> => {
    const headers = await getConfiguredResponseHeaders(path);
    for (const [name, value] of policyHeaders) headers.set(name, value);
    return headers;
  };

  const answer = async (
    route: TMountedRoute,
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> => {
    reply.hijack();
    const nodeRequest = request.raw;
    const nodeResponse = reply.raw;
    const send: typeof sendWebResponse = (response, webResponse, sendOptions) => {
      // While draining, tell the client this connection is ending, so it opens no new request on it.
      if (lifecycle.draining) response.shouldKeepAlive = false;
      return sendWebResponse(response, webResponse, sendOptions);
    };
    const original = splitUrl(ORIGINAL_URL.get(nodeRequest) ?? nodeRequest.url ?? "/");
    const path = belowBasePath(original.path, options.basePath) ?? original.path;

    const headers = toWebHeaders(nodeRequest);
    fillForwardedHeaders(headers, nodeRequest, options.listenPort);
    options.stampRequestHeaders(headers);

    const cookies = createCookieJar(headers.get("cookie"));
    // Decided from the cookies the client sent, as Proxy decides it, not from what the handler sets.
    const policyHeaders = options.getPolicyHeaders(path, cookies);
    if (!options.isAllowedForDomain(path, headers)) {
      nodeResponse.writeHead(404, { ...Object.fromEntries(policyHeaders), "content-length": "0" });
      nodeResponse.end();
      return;
    }
    if (isDeclaredBodyTooLarge(nodeRequest, bodyLimitBytes)) {
      sendBodyTooLarge(nodeRequest, nodeResponse);
      return;
    }

    const protocol = headers.get("x-forwarded-proto")?.includes("https") ? "https" : "http";
    const url = new URL(`${protocol}://${options.listenHost}:${options.listenPort}${path}${original.search}`);
    const webRequest = toWebRequest(nodeRequest, nodeResponse, { url, headers, bodyLimitBytes });
    const afterTasks: (() => unknown)[] = [];

    let webResponse: Response;
    let headOnly = false;
    try {
      const resolved = resolveMethod(await route.load(), nodeRequest.method ?? "GET");
      if (resolved.kind === "response") {
        webResponse = resolved.response;
      } else {
        headOnly = resolved.headOnly;
        const params = toRouteParams(request.params as Record<string, string | undefined>, route.catchAll);
        webResponse = await runWithRequestScope(
          { headers, cookies, after: (task) => afterTasks.push(task) },
          () => resolved.handler(webRequest, { params: Promise.resolve(params) })
        );
      }
    } catch (error) {
      const controlFlow = toControlFlowResponse(error);
      if (!controlFlow) {
        runAfterTasks(afterTasks, nodeResponse);
        if (isRequestBodyTooLarge(error)) {
          sendBodyTooLarge(nodeRequest, nodeResponse);
          return;
        }
        options.onHandlerError(error, webRequest);
        nodeResponse.writeHead(500, { "content-length": "0" });
        nodeResponse.end();
        discardUnreadBody(nodeRequest);
        return;
      }
      webResponse = controlFlow;
    }

    const extraHeaders = await getResponseHeaders(path, policyHeaders);
    // A response from `fetch` or `Response.redirect` has headers that cannot be changed: copy it.
    webResponse = new Response(webResponse.body, webResponse);
    cookies.applyTo(webResponse.headers);
    addNextVary(webResponse.headers);
    runAfterTasks(afterTasks, nodeResponse);
    try {
      await send(nodeResponse, webResponse, {
        headOnly: headOnly || nodeRequest.method === "HEAD",
        extraHeaders,
      });
    } catch (error) {
      options.onHandlerError(error, webRequest);
    } finally {
      discardUnreadBody(nodeRequest);
    }
  };

  for (const route of options.routes) {
    if (!options.groups.has(route.group)) continue;
    for (const url of route.patterns) {
      app.route({
        method: [...HTTP_METHODS],
        url,
        handler: (request, reply) => answer(route, request, reply),
      });
    }
  }

  // Written as Next.js writes its own: the same body, content type and configured headers.
  app.get("/health", async (request, reply) => {
    reply.hijack();
    const health = Response.json({ status: "ok" });
    addNextVary(health.headers);
    await sendWebResponse(reply.raw, health, {
      headOnly: false,
      extraHeaders: await getResponseHeaders(
        "/health",
        options.getPolicyHeaders("/health", createCookieJar(request.headers.cookie ?? null))
      ),
    });
  });
  // Ready means both processes can serve: this one is not shutting down, and Next.js answers its own
  // readiness check, which is where the database and cache are tested.
  app.get("/health/ready", (request, reply) => {
    if (options.isReady()) forwardToNext(request, reply);
    else void reply.code(503).send({ status: "unavailable" });
  });

  app.setNotFoundHandler((request, reply) => {
    const original = splitUrl(ORIGINAL_URL.get(request.raw) ?? request.url);
    const path = belowBasePath(original.path, options.basePath);
    const redirect = path !== null && options.groups.has(getRouteGroup(path)) ? findApiRedirect(path) : null;
    if (redirect) {
      const location = `${options.basePath}${redirect.location}${original.search}`;
      // Next.js sends the target as the body, and `Refresh` with a permanent redirect for old clients.
      reply.hijack();
      reply.raw.writeHead(redirect.status, {
        location,
        ...(redirect.status === 308 && { refresh: `0;url=${location}` }),
      });
      reply.raw.end(location);
      return;
    }
    forwardToNext(request, reply);
  });

  /** Resolves when every after-response task that has started is done; shutdown waits for it. */
  app.decorate("afterTasksSettled", async () => {
    while (pendingAfterTasks.size > 0) await Promise.allSettled([...pendingAfterTasks]);
  });

  /**
   * Stop accepting connections and resolve when the requests in flight are done. A connection that was
   * answering a request when the close began is not closed by Node when it goes idle: it would sit
   * until its keep-alive timeout. It is closed here as soon as it is idle.
   */
  app.decorate("drainAndClose", async () => {
    lifecycle.draining = true;
    const sweep = setInterval(() => app.server.closeIdleConnections(), 100);
    try {
      await app.close();
    } finally {
      clearInterval(sweep);
    }
  });

  await app.ready();
  return app;
};

declare module "fastify" {
  interface FastifyInstance {
    afterTasksSettled: () => Promise<void>;
    drainAndClose: () => Promise<void>;
  }
}
