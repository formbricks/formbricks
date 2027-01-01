// @vitest-environment node
import { Agent, type IncomingMessage, type Server, createServer, request as httpRequest } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { afterResponse, getRequestCookies, getRequestHeaders } from "@/lib/request-scope";
import { type TApiAppOptions, type TMountedRoute, createApiApp } from "./app";
import { ROUTE_GROUPS } from "./config";
import { createUpstream } from "./next-upstream";
import { type TRouteModule, toRouteDefinition } from "./route-table";

vi.mock("@/lib/utils/client-ip", () => ({ FORMBRICKS_CLIENT_IP_HEADER: "x-formbricks-client-ip" }));

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const route = (file: string, module: TRouteModule): TMountedRoute => {
  const definition = toRouteDefinition(file);
  if (!definition) throw new Error(`${file} is not a route`);
  return { ...definition, load: () => Promise.resolve(module) };
};

/** A stand-in for Next.js on a Unix socket: it answers with what it received. */
const startNext = async () => {
  const socketPath = join(tmpdir(), `fb-next-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
  const seen: IncomingMessage[] = [];
  const server: Server = createServer((request, response) => {
    seen.push(request);
    response.writeHead(request.url?.startsWith("/health/ready") ? 200 : 299, {
      "content-type": "text/plain; charset=utf-8",
      "x-from": "next",
      "set-cookie": ["a=1", "b=2"],
    });
    response.end(`next:${request.method}:${request.url}`);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  return { socketPath, seen };
};

const start = async (routes: TMountedRoute[], overrides: Partial<TApiAppOptions> = {}) => {
  const next = await startNext();
  const upstream = createUpstream({ socketPath: next.socketPath });
  const onHandlerError = vi.fn();
  const app = await createApiApp({
    routes,
    groups: new Set(ROUTE_GROUPS),
    basePath: "",
    listenHost: "0.0.0.0",
    listenPort: 3000,
    upstream,
    isReady: () => true,
    stampRequestHeaders: (headers) => {
      headers.set("x-request-id", "request-1");
      headers.delete("x-formbricks-client-ip");
    },
    isAllowedForDomain: () => true,
    getPolicyHeaders: () => [],
    getEarlyResponse: () => Promise.resolve(null),
    onHandlerError,
    onAfterTaskError: vi.fn(),
    ...overrides,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  closers.push(
    () => app.drainAndClose(),
    () => Promise.resolve(upstream.close())
  );
  const port = (app.server.address() as AddressInfo).port;
  return { app, next, onHandlerError, port, url: (path: string) => `http://127.0.0.1:${port}${path}` };
};

describe("answering a mounted route", () => {
  test("calls the handler with the URL, parameters and headers a Next.js route handler gets", async () => {
    const seen: Record<string, unknown> = {};
    const { url, next } = await start([
      route("api/v3/surveys/[surveyId]/route.ts", {
        GET: async (request, { params }) => {
          seen.url = request.url;
          seen.params = await params;
          seen.headers = Object.fromEntries(await getRequestHeaders());
          return Response.json({ ok: true });
        },
      }),
    ]);

    const response = await fetch(url("/api/v3/surveys/abc%20d?x=1"), {
      headers: { "x-formbricks-client-ip": "6.6.6.6", "x-forwarded-proto": "https" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(seen.url).toBe("https://0.0.0.0:3000/api/v3/surveys/abc%20d?x=1");
    expect(seen.params).toEqual({ surveyId: "abc d" });
    expect(seen.headers).toMatchObject({
      "x-request-id": "request-1",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "https",
    });
    expect(seen.headers).not.toHaveProperty("x-formbricks-client-ip");
    expect(next.seen).toHaveLength(0);
  });

  test("gives a catch-all its segments as a list, and an optional one nothing when empty", async () => {
    const seen: unknown[] = [];
    const handler: TRouteModule["GET"] = async (_request, { params }) => {
      seen.push(await params);
      return new Response(null, { status: 204 });
    };
    const { url } = await start([
      route("api/auth/[...all]/route.ts", { GET: handler }),
      route("storage/[workspaceId]/[[...path]]/route.ts", { GET: handler }),
    ]);

    await fetch(url("/api/auth/callback/google"));
    await fetch(url("/storage/w1"));
    await fetch(url("/storage/w1/public/a.png"));

    expect(seen).toEqual([
      { all: ["callback", "google"] },
      { workspaceId: "w1" },
      { workspaceId: "w1", path: ["public", "a.png"] },
    ]);
  });

  test("fills in HEAD, OPTIONS and 405 the way Next.js does for a route file", async () => {
    const { url } = await start([
      route("api/v3/things/route.ts", {
        GET: () => new Response("body", { headers: { "x-a": "1" } }),
        POST: () => new Response("made"),
      }),
    ]);

    const head = await fetch(url("/api/v3/things"), { method: "HEAD" });
    expect([head.status, head.headers.get("x-a"), await head.text()]).toEqual([200, "1", ""]);

    const options = await fetch(url("/api/v3/things"), { method: "OPTIONS" });
    expect([options.status, options.headers.get("allow")]).toEqual([204, "GET, HEAD, OPTIONS, POST"]);

    const put = await fetch(url("/api/v3/things"), { method: "PUT" });
    expect([put.status, await put.text()]).toEqual([405, ""]);
  });

  test("adds the configured response headers, replacing a handler's own", async () => {
    const { url } = await start([
      route("api/v1/client/[workspaceId]/environment/route.ts", {
        GET: () =>
          new Response("x", {
            headers: {
              "x-content-type-options": "handler",
              "access-control-allow-origin": "https://a.example",
            },
          }),
      }),
    ]);

    const response = await fetch(url("/api/v1/client/w1/environment"));

    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  test("a cookie the response sets twice in the same words is sent once, as Next.js sends it", async () => {
    const { url } = await start([
      route("api/auth/[...all]/route.ts", {
        POST: () => {
          const headers = new Headers();
          headers.append("set-cookie", "a=; Max-Age=0; Path=/");
          headers.append("set-cookie", "b=1; Path=/");
          headers.append("set-cookie", "a=; Max-Age=0; Path=/");
          headers.append("set-cookie", "a=2; Path=/");
          return new Response("ok", { headers });
        },
      }),
    ]);

    const response = await fetch(url("/api/auth/sign-out"), { method: "POST" });

    expect(response.headers.getSetCookie()).toEqual(["a=; Max-Age=0; Path=/", "b=1; Path=/", "a=2; Path=/"]);
  });

  test("an after-response task still reads the request it was scheduled in", async () => {
    const seen: (string | null)[] = [];
    const { url, app } = await start([
      route("api/v3/audited/route.ts", {
        GET: () => {
          afterResponse(async () => {
            seen.push((await getRequestHeaders()).get("user-agent"));
            seen.push((await getRequestCookies()).get("a")?.value ?? null);
          });
          return new Response("ok");
        },
      }),
    ]);

    await fetch(url("/api/v3/audited"), { headers: { "user-agent": "probe/1", cookie: "a=1" } });
    await app.afterTasksSettled();
    await vi.waitFor(() => expect(seen).toEqual(["probe/1", "1"]));
  });

  test("reads and writes cookies through the request scope, and runs after-response tasks once the response is out", async () => {
    const order: string[] = [];
    const { url, app } = await start([
      route("api/internal/session/route.ts", {
        POST: async () => {
          const cookies = await getRequestCookies();
          order.push(`read:${cookies.get("a")?.value}`);
          cookies.set("b", "2 2", { httpOnly: true, sameSite: "lax" });
          cookies.delete("a");
          afterResponse(() => {
            order.push("after");
          });
          return new Response("done", { headers: { "set-cookie": "own=1" } });
        },
      }),
    ]);

    const response = await fetch(url("/api/internal/session"), {
      method: "POST",
      headers: { cookie: "a=first; a=last" },
    });
    order.push(`response:${await response.text()}`);
    await app.afterTasksSettled();

    // The same merge as Next.js: the response's own cookie first, then the writes, each written once.
    expect(response.headers.getSetCookie()).toEqual([
      "own=1; Path=/",
      "a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "b=2%202; Path=/; HttpOnly; SameSite=lax",
    ]);
    expect(order[0]).toBe("read:last");
    expect(order).toContain("after");
  });

  test("answers 500 with no body and reports the error when a handler throws", async () => {
    const failure = new Error("boom");
    const { url, onHandlerError } = await start([
      route("api/v3/broken/route.ts", {
        GET: () => {
          throw failure;
        },
      }),
    ]);

    const response = await fetch(url("/api/v3/broken"));

    expect([response.status, await response.text()]).toEqual([500, ""]);
    expect(onHandlerError).toHaveBeenCalledWith(failure, { method: "GET", route: "/api/v3/broken" });
  });

  test("reports the route pattern of a failed request, which cannot carry a secret", async () => {
    const { url, onHandlerError } = await start([
      route("api/v3/hooks/[token]/route.ts", {
        POST: () => {
          throw new Error("boom");
        },
      }),
    ]);

    await fetch(url("/api/v3/hooks/secret-token"), { method: "POST" });

    expect(onHandlerError.mock.calls[0][1]).toMatchObject({ route: "/api/v3/hooks/:token" });
  });

  test.each([
    [
      "the domain check throws",
      {
        isAllowedForDomain: () => {
          throw new Error("domain");
        },
      },
    ],
    [
      "the policy cannot be built",
      {
        getPolicyHeaders: () => {
          throw new Error("policy");
        },
      },
    ],
    ["the early check rejects", { getEarlyResponse: () => Promise.reject(new Error("early")) }],
  ])("answers 500 instead of leaving the socket open when %s", async (_name, overrides) => {
    const { url, onHandlerError } = await start(
      [route("api/v3/ok/route.ts", { GET: () => new Response("ok") })],
      overrides
    );

    const response = await fetch(url("/api/v3/ok"), { signal: AbortSignal.timeout(5000) });

    expect(response.status).toBe(500);
    expect(onHandlerError).toHaveBeenCalledTimes(1);
  });

  test("answers 500 when a handler returns something that is not a Response", async () => {
    const { url } = await start([
      route("api/v3/odd/route.ts", { GET: () => ({ not: "a response" }) as unknown as Response }),
    ]);

    expect((await fetch(url("/api/v3/odd"), { signal: AbortSignal.timeout(5000) })).status).toBe(500);
  });

  test("puts the configured and policy headers on the answers it writes itself", async () => {
    const { url } = await start(
      [
        route("api/v3/broken/route.ts", {
          GET: () => {
            throw new Error("boom");
          },
        }),
        route("api/v3/blocked/route.ts", { GET: () => new Response("never") }),
      ],
      {
        getPolicyHeaders: () => [["content-security-policy", "default-src 'none'"]],
        isAllowedForDomain: (path: string) => path !== "/api/v3/blocked",
      }
    );

    for (const [path, status] of [
      ["/api/v3/broken", 500],
      ["/api/v3/blocked", 404],
    ] as const) {
      const response = await fetch(url(path));
      expect(response.status).toBe(status);
      expect(response.headers.get("content-security-policy")).toBe("default-src 'none'");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("strict-transport-security")).toContain("max-age");
    }
  });

  test("gives the early check the address the server listens on, whatever Host the client sends", async () => {
    const origins: string[] = [];
    const { url } = await start([route("api/v3/ok/route.ts", { GET: () => new Response("ok") })], {
      getEarlyResponse: (requestUrl: URL) => {
        origins.push(requestUrl.origin);
        return Promise.resolve(null);
      },
    });

    await fetch(url("/api/v3/ok"), { headers: { "x-forwarded-host": "attacker.example" } });

    // `listenHost` and `listenPort` of the options, not the socket's and not a header's.
    expect(origins).toEqual(["http://0.0.0.0:3000"]);
  });

  test("gives the front door's own answer before the route runs", async () => {
    const handler = vi.fn(() => new Response("route"));
    const { url } = await start([route("api/v3/ok/route.ts", { GET: handler })], {
      getEarlyResponse: (requestUrl: URL) =>
        Promise.resolve(
          requestUrl.searchParams.has("stop") ? Response.json({ error: "stopped" }, { status: 400 }) : null
        ),
      getPolicyHeaders: () => [["content-security-policy", "default-src 'none'"]],
    });

    const stopped = await fetch(url("/api/v3/ok?stop=1"));
    expect([stopped.status, await stopped.json()]).toEqual([400, { error: "stopped" }]);
    expect(stopped.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(handler).not.toHaveBeenCalled();

    expect(await (await fetch(url("/api/v3/ok"))).text()).toBe("route");
  });

  test("builds the request URL with brackets when it listens on an IPv6 address", async () => {
    const seen = vi.fn((request: Request) => new Response(request.url));
    const { url } = await start([route("api/v3/ok/route.ts", { GET: seen })], { listenHost: "::" });

    expect(await (await fetch(url("/api/v3/ok?a=1"))).text()).toMatch(
      /^http:\/\/\[::\]:\d+\/api\/v3\/ok\?a=1$/
    );
  });

  test("limits how long one request may take to arrive, as Node does by default", async () => {
    const { app } = await start([]);

    expect(app.server.requestTimeout).toBe(300_000);
  });

  test("answers redirect() and notFound() from shared code as a Next.js route handler does", async () => {
    const { url } = await start([
      route("api/auth/saml/callback/route.ts", {
        GET: async () => {
          (await getRequestCookies()).set("seen", "1");
          throw Object.assign(new Error("NEXT_REDIRECT"), {
            digest: "NEXT_REDIRECT;replace;/auth/login?a=1;b=2;307;",
          });
        },
        POST: () => {
          throw Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
            digest: "NEXT_HTTP_ERROR_FALLBACK;404",
          });
        },
      }),
    ]);

    const redirected = await fetch(url("/api/auth/saml/callback"), { redirect: "manual" });
    expect([
      redirected.status,
      redirected.headers.get("location"),
      redirected.headers.getSetCookie(),
    ]).toEqual([307, "/auth/login?a=1;b=2", ["seen=1; Path=/"]]);

    const missing = await fetch(url("/api/auth/saml/callback"), { method: "POST" });
    expect([missing.status, await missing.text()]).toEqual([404, ""]);
  });

  test("answers 404 for a path the request's domain may not serve", async () => {
    const handler = vi.fn(() => new Response("x"));
    const { url } = await start([route("api/v3/surveys/route.ts", { GET: handler })], {
      isAllowedForDomain: (path, headers) =>
        !(path === "/api/v3/surveys" && headers.get("host")?.startsWith("127.")),
    });

    const response = await fetch(url("/api/v3/surveys"));

    expect([response.status, await response.text()]).toEqual([404, ""]);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("policy headers", () => {
  test("puts the request's policy on what it answers, from the cookies the client sent, over a handler's own", async () => {
    const getPolicyHeaders = vi.fn(
      (path: string, cookies: { get: (name: string) => { value: string } | undefined }) => [
        [
          "content-security-policy",
          `policy for ${path} session=${cookies.get("session")?.value ?? "none"}`,
        ] as [string, string],
      ]
    );
    const { url } = await start(
      [
        route("api/v3/surveys/route.ts", {
          GET: async () => {
            (await getRequestCookies()).set("session", "new");
            return new Response("ok", { headers: { "content-security-policy": "handler's own" } });
          },
        }),
      ],
      { getPolicyHeaders }
    );

    const signedOut = await fetch(url("/api/v3/surveys"));
    expect(signedOut.headers.get("content-security-policy")).toBe("policy for /api/v3/surveys session=none");
    const signedIn = await fetch(url("/api/v3/surveys"), { headers: { cookie: "session=abc" } });
    expect(signedIn.headers.get("content-security-policy")).toBe("policy for /api/v3/surveys session=abc");
    expect((await fetch(url("/health"))).headers.get("content-security-policy")).toBe(
      "policy for /health session=none"
    );
    // What Next.js answers gets its policy from Next.js.
    expect(getPolicyHeaders).toHaveBeenCalledTimes(3);
    await fetch(url("/some/page"));
    expect(getPolicyHeaders).toHaveBeenCalledTimes(3);
  });
});

describe("requests the framework would answer itself", () => {
  const send = (
    port: number,
    options: { method: string; path: string; headers?: Record<string, string>; body?: string }
  ) =>
    new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const outgoing = httpRequest({ port, host: "127.0.0.1", ...options }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      });
      outgoing.on("error", reject);
      outgoing.end(options.body);
    });

  test.each([["nonsense"], [""], ["application/json; charset"]])(
    "a body with the content type %j reaches the handler, and Next.js for a page",
    async (contentType) => {
      const { port } = await start([
        route("api/v3/echo/route.ts", {
          POST: async (request: Request) => new Response(`handler:${await request.text()}`),
        }),
      ]);
      const headers = { "content-type": contentType };

      expect(await send(port, { method: "POST", path: "/api/v3/echo", headers, body: "x" })).toEqual({
        status: 200,
        body: "handler:x",
      });
      expect(await send(port, { method: "POST", path: "/some/page", headers, body: "x" })).toEqual({
        status: 299,
        body: "next:POST:/some/page",
      });
    }
  );

  test("a very long path segment reaches the handler", async () => {
    const { port } = await start([
      route("api/v1/client/[workspaceId]/environment/route.ts", {
        GET: async (_request, context) =>
          new Response(String(String((await context.params).workspaceId).length)),
      }),
    ]);

    expect(
      await send(port, { method: "GET", path: `/api/v1/client/${"a".repeat(6000)}/environment` })
    ).toEqual({
      status: 200,
      body: "6000",
    });
  });

  test("a method with a body and no content type is forwarded like any other", async () => {
    const { port } = await start([]);

    expect(await send(port, { method: "QUERY", path: "/some/page", body: "x" })).toEqual({
      status: 299,
      body: "next:QUERY:/some/page",
    });
  });

  test("not ready is answered with the headers every answer carries", async () => {
    const { url } = await start([], {
      isReady: () => false,
      getPolicyHeaders: () => [["content-security-policy", "default-src 'none'"]],
    });

    const response = await fetch(url("/health/ready"));
    expect([response.status, await response.json()]).toEqual([503, { status: "unavailable" }]);
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("an HTTP/1.0 client", () => {
  test("gets a forwarded body it can read: not chunked, ended by closing", async () => {
    const { port } = await start([]);

    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => socket.write("GET /some/page HTTP/1.0\r\n\r\n"));
      let received = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => (received += chunk));
      socket.on("end", () => resolve(received));
      socket.on("error", reject);
    });

    const [head, body] = raw.split("\r\n\r\n");
    expect(head).not.toMatch(/transfer-encoding/i);
    expect(body).toBe("next:GET:/some/page");
  });
});

describe("an upgrade request in production", () => {
  test("is forwarded as a plain request, without the headers that would make Next.js hold the socket", async () => {
    const { port, next } = await start([]);

    const status = await new Promise<number | undefined>((resolve, reject) => {
      httpRequest(
        { port, host: "127.0.0.1", path: "/nope", headers: { connection: "Upgrade", upgrade: "websocket" } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        }
      )
        .on("error", reject)
        .end();
    });

    expect(status).toBe(299);
    expect(next.seen[0].headers.upgrade).toBeUndefined();
    expect(next.seen[0].headers.connection).not.toMatch(/upgrade/i);
  });
});

describe("a path the two routers could read differently", () => {
  test("goes to Next.js as it arrived, whatever route it would match here", async () => {
    const storage = vi.fn(() => new Response("stored"));
    const { port, next } = await start([
      route("storage/[workspaceId]/[accessType]/[fileName]/route.ts", { GET: storage }),
      route("api/v3/surveys/route.ts", { GET: () => new Response("surveys") }),
    ]);
    const get = (path: string) =>
      new Promise<string>((resolve, reject) => {
        httpRequest({ port, host: "127.0.0.1", path }, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (body += chunk));
          response.on("end", () => resolve(body));
        })
          .on("error", reject)
          .end();
      });

    expect(await get("/api/v3/surveys")).toBe("surveys");
    expect(await get("/storage/ws/public/a%20b.png")).toBe("stored");
    const unusual = [
      "/storage/../api/v3/surveys",
      "/api/v3/%73urveys",
      "/storage/ws/public/..%2Fx",
      "//api/v3/surveys",
      // A malformed escape must not throw in the router's rewrite step, which nothing guards.
      "/api/v2/organizations/%zz/project-teams",
      "/api/v3/surveys#x",
      "/api/v3/surveys?a=1#x",
    ];
    for (const path of unusual) expect(await get(path)).toBe(`next:GET:${path}`);
    expect(storage).toHaveBeenCalledTimes(1);
    expect(next.seen.map((request) => request.url)).toEqual(unusual);
  });
});

describe("vary", () => {
  test("sends the Vary header Next.js sends on a route response, before a handler's own", async () => {
    const { url } = await start([
      route("api/v3/plain/route.ts", { GET: () => new Response("ok") }),
      route("api/v3/cors/route.ts", { GET: () => new Response("ok", { headers: { vary: "Origin" } }) }),
    ]);
    const base = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch";

    expect((await fetch(url("/api/v3/plain"))).headers.get("vary")).toBe(base);
    expect((await fetch(url("/api/v3/cors"))).headers.get("vary")).toBe(`${base}, Origin`);
    expect((await fetch(url("/health"))).headers.get("vary")).toBe(base);
  });
});

describe("response bodies", () => {
  test("is not compressed, as a Next.js route handler's response is not", async () => {
    const big = JSON.stringify({ items: Array.from({ length: 400 }, (_, index) => `item-${index}`) });
    const { port } = await start([
      route("api/v3/big/route.ts", {
        GET: () => new Response(big, { headers: { "content-type": "application/json" } }),
      }),
    ]);

    const encoding = await new Promise<string | undefined>((resolve, reject) => {
      httpRequest(
        { port, host: "127.0.0.1", path: "/api/v3/big", headers: { "accept-encoding": "gzip, deflate, br" } },
        (response) => {
          response.resume();
          resolve(response.headers["content-encoding"]);
        }
      )
        .on("error", reject)
        .end();
    });
    expect(encoding).toBeUndefined();
  });

  test("sends a streamed event to the client before the stream ends", async () => {
    let finish: (() => void) | undefined;
    const { url } = await start([
      route("api/mcp/route.ts", {
        GET: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("data: first\n\n"));
                finish = () => controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } }
          ),
      }),
    ]);

    const response = await fetch(url("/api/mcp"), { headers: { "accept-encoding": "gzip" } });
    const reader = response.body?.getReader();
    const first = await reader?.read();

    expect(new TextDecoder().decode(first?.value)).toBe("data: first\n\n");
    finish?.();
    expect((await reader?.read())?.done).toBe(true);
  });
});

describe("shutdown", () => {
  test("finishes a request in flight, tells its client the connection is ending, and does not wait for keep-alive", async () => {
    const { app, url } = await start(
      [
        route("api/v3/slow/route.ts", {
          GET: async () => {
            await new Promise((resolve) => setTimeout(resolve, 200));
            return new Response("done");
          },
        }),
      ],
      { keepAliveTimeoutMs: 60_000 }
    );

    const pending = fetch(url("/api/v3/slow"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    const closed = app.drainAndClose();
    const response = await pending;

    expect([response.status, response.headers.get("connection"), await response.text()]).toEqual([
      200,
      "close",
      "done",
    ]);
    await closed;
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(fetch(url("/api/v3/slow"))).rejects.toThrow(/fetch failed/);
  });
});

describe("a body the handler does not read", () => {
  const upload = "x".repeat(5 * 1024 * 1024);
  const post = (port: number, path: string, agent: Agent) =>
    new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const outgoing = httpRequest({ port, host: "127.0.0.1", path, method: "POST", agent }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body }));
      });
      outgoing.on("error", reject);
      outgoing.end(upload);
    });

  test("is read to its end and thrown away: the client gets its answer and keeps its connection", async () => {
    const { port } = await start([
      route("api/v3/refused/route.ts", { POST: () => new Response("no", { status: 401 }) }),
      route("api/v3/partly/route.ts", {
        POST: async (request: Request) => {
          const reader = request.body?.getReader();
          await reader?.read();
          await reader?.cancel();
          return new Response("enough", { status: 422 });
        },
      }),
      route("api/v3/read/route.ts", {
        POST: async (request: Request) => new Response(String((await request.text()).length)),
      }),
    ]);
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const sockets = new Set<unknown>();
    agent.on("free", (socket) => sockets.add(socket));

    expect(await post(port, "/api/v3/refused", agent)).toEqual({ status: 401, body: "no" });
    expect(await post(port, "/api/v3/partly", agent)).toEqual({ status: 422, body: "enough" });
    // The next request on the same connection is read from its own first byte.
    expect(await post(port, "/api/v3/read", agent)).toEqual({ status: 200, body: String(upload.length) });
    expect(sockets.size).toBe(1);
    agent.destroy();
  });

  test("is still cut off at the body limit", async () => {
    const { port } = await start(
      [route("api/v3/refused/route.ts", { POST: () => new Response("no", { status: 401 }) })],
      { bodyLimitBytes: 1024 * 1024 }
    );
    const sent = await new Promise<string>((resolve) => {
      const outgoing = httpRequest(
        {
          port,
          host: "127.0.0.1",
          path: "/api/v3/refused",
          method: "POST",
          headers: { "transfer-encoding": "chunked" },
        },
        (response) => {
          response.resume();
          response.on("close", () => resolve(`answered ${response.statusCode}, then closed`));
        }
      );
      outgoing.on("error", () => resolve("connection closed"));
      const chunk = Buffer.alloc(64 * 1024);
      const more = () => {
        while (outgoing.write(chunk));
        outgoing.once("drain", more);
      };
      more();
    });
    expect(sent).toMatch(/closed/);
  });
});

describe("request bodies", () => {
  const echo = route("api/v3/echo/route.ts", { POST: async (request) => new Response(await request.text()) });

  test("streams the body to the handler", async () => {
    const { url } = await start([echo]);
    const response = await fetch(url("/api/v3/echo"), { method: "POST", body: "x".repeat(200_000) });
    expect(await response.text()).toHaveLength(200_000);
  });

  test("refuses a declared length over the limit with 413 before reading it", async () => {
    const { url } = await start([echo], { bodyLimitBytes: 1024 });
    const response = await fetch(url("/api/v3/echo"), { method: "POST", body: "x".repeat(2048) });
    expect([response.status, response.headers.get("connection")]).toEqual([413, "close"]);
  });

  test("answers 413 without stalling when a chunked body grows past the limit", async () => {
    const { port } = await start([echo], { bodyLimitBytes: 1024 });
    const started = Date.now();

    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest({ port, host: "127.0.0.1", path: "/api/v3/echo", method: "POST" });
      request.on("response", (response) => {
        resolve(response.statusCode ?? 0);
        response.resume();
      });
      request.on("error", reject);
      // No Content-Length: the server only learns the size by reading. The client never ends the body.
      const timer = setInterval(() => request.write(Buffer.alloc(512, 120)), 5);
      request.on("close", () => clearInterval(timer));
    });

    expect(status).toBe(413);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("aborts the request's signal when the client goes away", async () => {
    let aborted: (() => void) | undefined;
    const wasAborted = new Promise<void>((resolve) => (aborted = resolve));
    const { url } = await start([
      route("api/v3/slow/route.ts", {
        GET: (request) => {
          request.signal.addEventListener("abort", () => aborted?.());
          return new Promise<Response>(() => undefined);
        },
      }),
    ]);

    const controller = new AbortController();
    const pending = fetch(url("/api/v3/slow"), { signal: controller.signal }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await pending;

    await expect(wasAborted).resolves.toBeUndefined();
  });

  test("cuts the connection when a response body fails part-way, so a short body cannot pass for a whole one", async () => {
    const { url } = await start([
      route("api/v3/stream/route.ts", {
        GET: () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("partial"));
              },
              pull(controller) {
                controller.error(new Error("source failed"));
              },
            })
          ),
      }),
    ]);

    // The cut can land before or after the status line reaches the client; either way the read fails.
    await expect(fetch(url("/api/v3/stream")).then((response) => response.text())).rejects.toThrow(
      /terminated|fetch failed/
    );
  });
});

describe("what goes to Next.js", () => {
  const surveys = route("api/v3/surveys/route.ts", { GET: () => new Response("api") });

  test("a route whose group is not mounted, with the client's address filled in and its copy of the internal header removed", async () => {
    const { url, next } = await start([surveys], { groups: new Set(["internal"]) });

    const response = await fetch(url("/api/v3/surveys?x=1"), {
      headers: { "x-formbricks-client-ip": "6.6.6.6" },
    });

    expect([response.status, await response.text()]).toEqual([299, "next:GET:/api/v3/surveys?x=1"]);
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(next.seen[0].headers["x-forwarded-for"]).toBe("127.0.0.1");
    expect(next.seen[0].headers).not.toHaveProperty("x-formbricks-client-ip");
  });

  test("pages, a trailing slash and a path outside the base path", async () => {
    const { url } = await start([surveys], { basePath: "/fb" });

    expect(await (await fetch(url("/fb/api/v3/surveys"))).text()).toBe("api");
    expect(await (await fetch(url("/fb/api/v3/surveys/"))).text()).toBe("next:GET:/fb/api/v3/surveys/");
    expect(await (await fetch(url("/fb/workspaces/w1"))).text()).toBe("next:GET:/fb/workspaces/w1");
    expect(await (await fetch(url("/api/v3/surveys"))).text()).toBe("next:GET:/api/v3/surveys");
    expect(await (await fetch(url("/fbx/api/v3/surveys"))).text()).toBe("next:GET:/fbx/api/v3/surveys");
  });

  test("answers 502 when Next.js cannot be reached", async () => {
    const { url } = await start([surveys], {
      upstream: createUpstream({ socketPath: join(tmpdir(), "fb-missing.sock") }),
    });
    expect((await fetch(url("/workspaces/w1"))).status).toBe(502);
  });
});

describe("redirects, rewrites and health", () => {
  test("redirects an old API path itself when its group is mounted, and leaves it to Next.js otherwise", async () => {
    const mounted = await start([], { basePath: "/fb" });
    const redirected = await fetch(mounted.url("/fb/api/v1/me?a=1"), { redirect: "manual" });
    expect([
      redirected.status,
      redirected.headers.get("location"),
      redirected.headers.get("refresh"),
    ]).toEqual([308, "/fb/api/v1/management/me?a=1", "0;url=/fb/api/v1/management/me?a=1"]);

    const unmounted = await start([], { groups: new Set(["internal"]) });
    expect((await fetch(unmounted.url("/api/v1/me"), { redirect: "manual" })).status).toBe(299);
  });

  test("serves a rewritten path from its target route, with the URL the client asked for", async () => {
    const { url } = await start([
      route("api/v2/organizations/[organizationId]/workspace-teams/route.ts", {
        GET: async (request, { params }) =>
          Response.json({ url: new URL(request.url).pathname, ...(await params) }),
      }),
    ]);

    const response = await fetch(url("/api/v2/organizations/o1/project-teams"));

    expect(await response.json()).toEqual({
      url: "/api/v2/organizations/o1/project-teams",
      organizationId: "o1",
    });
  });

  test("is alive on its own, and ready only when it says so and Next.js agrees", async () => {
    let ready = false;
    const { url } = await start([], { isReady: () => ready });

    expect(await (await fetch(url("/health"))).json()).toEqual({ status: "ok" });
    expect((await fetch(url("/health/ready"))).status).toBe(503);
    ready = true;
    expect((await fetch(url("/health/ready"))).status).toBe(200);
  });
});
