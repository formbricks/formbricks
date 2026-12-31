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
import { type TCookieJar, type TCookieReader, createCookieJar } from "./cookie-jar";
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
  /**
   * An answer the front of the application gives before any route runs, or null to run the route.
   * Proxy gives it in a single-process container.
   */
  getEarlyResponse: (url: URL, headers: Headers, cookies: TCookieReader) => Promise<Response | null>;
  /** `route` is the pattern that matched: a path can carry a secret, a pattern cannot. */
  onHandlerError: (error: unknown, request: THandlerErrorRequest) => void;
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

export type THandlerErrorRequest = { method: string; route: string };

/** Whole-request limit of the public server: Node's own default, which Fastify otherwise turns off. */
const REQUEST_TIMEOUT_MS = 300_000;

export const createApiApp = async (options: TApiAppOptions): Promise<FastifyInstance> => {
  const bodyLimitBytes = options.bodyLimitBytes ?? REQUEST_BODY_LIMIT_BYTES;
  const pendingAfterTasks = new Set<Promise<void>>();
  const lifecycle = { draining: false };
  // An IPv6 address needs brackets in a URL, as Next.js writes it.
  const urlHost = options.listenHost.includes(":") ? `[${options.listenHost}]` : options.listenHost;

  const app = Fastify({
    // Bodies are streamed to the handler by the bridge; Fastify never reads one.
    // Node's own default, which is what Next.js has in single mode; Fastify's is 72 seconds.
    keepAliveTimeout: options.keepAliveTimeoutMs ?? 5000,
    // A client that trickles a request cannot hold a connection for ever.
    requestTimeout: REQUEST_TIMEOUT_MS,
    // On close: finish the requests in flight, close connections that are idle.
    forceCloseConnections: "idle",
    return503OnClosing: false,
    exposeHeadRoutes: false,
    routerOptions: {
      caseSensitive: true,
      ignoreTrailingSlash: false,
      ignoreDuplicateSlashes: false,
      // Above any URL Node accepts (16 KB of headers), so the router never answers for a long segment.
      maxParamLength: 16 * 1024,
    },
    // Routing uses the path below the base path, after rewrites. The untouched URL is kept for Next.js.
    rewriteUrl: (request) => {
      const url = request.url ?? "/";
      ORIGINAL_URL.set(request, url);
      // Fastify calls this unguarded: a throw here would be an uncaught exception in the front door.
      try {
        // The router ends a path at `#`, the checks on the path do not: such a target is never routed here.
        if (url.includes("#")) return UNROUTED;
        const { path, search } = splitUrl(url);
        // A path the two routers could read differently is Next.js's to answer (see canonical-path.ts).
        if (!isCanonicalPath(path)) return UNROUTED;
        const below = belowBasePath(path, options.basePath);
        // Not under the base path: no route may match, and Next.js answers as it always has.
        if (below === null) return UNROUTED;
        // Next.js redirects a trailing slash to the path without it, and still does: it gets the request.
        if (below.length > 1 && below.endsWith("/")) return UNROUTED;
        return `${applyApiRewrites(below)}${search}`;
      } catch {
        return UNROUTED;
      }
    },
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

  /** An answer the server writes itself carries the headers every other response does. */
  const sendPlain = async (
    response: ServerResponse,
    status: number,
    path: string,
    policyHeaders: [string, string][]
  ): Promise<void> => {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const headers = await getResponseHeaders(path, policyHeaders).catch(() => new Headers());
    response.writeHead(status, { ...Object.fromEntries(headers), "content-length": "0" });
    response.end();
  };

  const answer = async (
    route: TMountedRoute,
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> => {
    reply.hijack();
    const nodeRequest = request.raw;
    const nodeResponse = reply.raw;
    const original = splitUrl(ORIGINAL_URL.get(nodeRequest) ?? nodeRequest.url ?? "/");
    const path = belowBasePath(original.path, options.basePath) ?? original.path;
    let policyHeaders: [string, string][] = [];
    try {
      const headers = toWebHeaders(nodeRequest);
      fillForwardedHeaders(headers, nodeRequest, options.listenPort);
      options.stampRequestHeaders(headers);

      const cookies = createCookieJar(headers.get("cookie"));
      // Decided from the cookies the client sent, as Proxy decides it, not from what the handler sets.
      policyHeaders = options.getPolicyHeaders(path, cookies);
      if (!options.isAllowedForDomain(path, headers)) {
        await sendPlain(nodeResponse, 404, path, policyHeaders);
        return;
      }
      if (isDeclaredBodyTooLarge(nodeRequest, bodyLimitBytes)) {
        sendBodyTooLarge(nodeRequest, nodeResponse, await getResponseHeaders(path, policyHeaders));
        return;
      }

      const protocol = headers.get("x-forwarded-proto")?.includes("https") ? "https" : "http";
      const url = new URL(`${protocol}://${urlHost}:${options.listenPort}${path}${original.search}`);
      const webRequest = toWebRequest(nodeRequest, nodeResponse, { url, headers, bodyLimitBytes });
      await answerWith(route, request, webRequest, { nodeResponse, path, headers, cookies, policyHeaders });
    } catch (error) {
      // Nothing above may leave the socket without an answer: the reply is hijacked, so nobody else
      // will write one.
      options.onHandlerError(error, { method: nodeRequest.method ?? "GET", route: route.patterns[0] });
      await sendPlain(nodeResponse, 500, path, policyHeaders);
    } finally {
      discardUnreadBody(nodeRequest);
    }
  };

  type TAnswerScope = {
    nodeResponse: ServerResponse;
    path: string;
    headers: Headers;
    cookies: TCookieJar;
    policyHeaders: [string, string][];
    afterTasks: (() => unknown)[];
  };

  /** Runs the route's handler. Null means the answer is already written (the body was too large). */
  const runRoute = async (
    route: TMountedRoute,
    request: FastifyRequest,
    webRequest: Request,
    scope: TAnswerScope
  ): Promise<{ response: Response; headOnly: boolean } | null> => {
    const { nodeResponse, path, headers, cookies, policyHeaders, afterTasks } = scope;
    try {
      const resolved = resolveMethod(await route.load(), request.raw.method ?? "GET");
      if (resolved.kind === "response") return { response: resolved.response, headOnly: false };
      const params = toRouteParams(request.params as Record<string, string | undefined>, route.catchAll);
      const response: unknown = await runWithRequestScope(
        { headers, cookies, after: (task) => afterTasks.push(task) },
        () => resolved.handler(webRequest, { params: Promise.resolve(params) })
      );
      if (!(response instanceof Response)) {
        throw new TypeError(`The handler of ${route.patterns[0]} did not return a Response`);
      }
      return { response, headOnly: resolved.headOnly };
    } catch (error) {
      const controlFlow = toControlFlowResponse(error);
      if (controlFlow) return { response: controlFlow, headOnly: false };
      // What the handler scheduled still runs, as after a Next.js route that threw.
      runAfterTasks(afterTasks, nodeResponse);
      if (!isRequestBodyTooLarge(error)) throw error;
      sendBodyTooLarge(request.raw, nodeResponse, await getResponseHeaders(path, policyHeaders));
      return null;
    }
  };

  const answerWith = async (
    route: TMountedRoute,
    request: FastifyRequest,
    webRequest: Request,
    scope: Omit<TAnswerScope, "afterTasks">
  ): Promise<void> => {
    const { nodeResponse, path, headers, cookies, policyHeaders } = scope;
    const afterTasks: (() => unknown)[] = [];

    // Proxy answers these before any route in a single-process container.
    const early = await options.getEarlyResponse(new URL(webRequest.url), headers, cookies);
    const result = early
      ? { response: early, headOnly: false }
      : await runRoute(route, request, webRequest, { ...scope, afterTasks });
    if (result === null) return;

    const extraHeaders = await getResponseHeaders(path, policyHeaders);
    // A response from `fetch` or `Response.redirect` has headers that cannot be changed: copy it.
    const webResponse = new Response(result.response.body, result.response);
    cookies.applyTo(webResponse.headers);
    if (!early) addNextVary(webResponse.headers);
    runAfterTasks(afterTasks, nodeResponse);
    // While draining, tell the client this connection is ending, so it opens no new request on it.
    if (lifecycle.draining) nodeResponse.shouldKeepAlive = false;
    await sendWebResponse(nodeResponse, webResponse, {
      headOnly: result.headOnly || request.raw.method === "HEAD",
      extraHeaders,
    });
  };

  /**
   * Every request is decided in the `onRequest` hook, the first step that knows the route: answer it
   * here, or hand it to Next.js. Fastify's later steps (content type and body checks) would answer
   * some requests with its own errors, which neither the handler nor Next.js gives; none of them run.
   */
  type TFront = (request: FastifyRequest, reply: FastifyReply) => void | Promise<void>;
  const unreachable = (): never => {
    throw new Error("A request reached a Fastify handler: the onRequest hook answers every one");
  };
  const mount = (url: string, front: TFront): void => {
    app.route({ method: [...HTTP_METHODS], url, config: { front }, handler: unreachable });
  };

  for (const route of options.routes) {
    if (!options.groups.has(route.group)) continue;
    for (const url of route.patterns) mount(url, (request, reply) => answer(route, request, reply));
  }

  const sendOwn = async (request: FastifyRequest, reply: FastifyReply, response: Response): Promise<void> => {
    reply.hijack();
    const path = splitUrl(request.url).path;
    try {
      addNextVary(response.headers);
      await sendWebResponse(reply.raw, response, {
        extraHeaders: await getResponseHeaders(
          path,
          options.getPolicyHeaders(path, createCookieJar(request.headers.cookie ?? null))
        ),
      });
    } catch (error) {
      // The reply is ours now: nothing else answers this socket.
      options.onHandlerError(error, { method: request.method, route: path });
      await sendPlain(reply.raw, 500, path, []);
    }
  };
  const onlyGet =
    (front: TFront): TFront =>
    (request, reply) =>
      request.method === "GET" ? front(request, reply) : forwardToNext(request, reply);

  // Written as Next.js writes its own: the same body, content type and configured headers.
  mount(
    "/health",
    onlyGet((request, reply) => sendOwn(request, reply, Response.json({ status: "ok" })))
  );
  // Ready means both processes can serve: this one is not shutting down, and Next.js answers its own
  // readiness check, which is where the database and cache are tested.
  mount(
    "/health/ready",
    onlyGet((request, reply) =>
      options.isReady()
        ? forwardToNext(request, reply)
        : sendOwn(request, reply, Response.json({ status: "unavailable" }, { status: 503 }))
    )
  );

  const answerUnmatched: TFront = (request, reply) => {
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
  };
  app.setNotFoundHandler(unreachable);

  app.addHook("onRequest", async (request, reply) => {
    const front = request.is404 ? answerUnmatched : (request.routeOptions.config as { front?: TFront }).front;
    await (front ?? answerUnmatched)(request, reply);
    return reply;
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
