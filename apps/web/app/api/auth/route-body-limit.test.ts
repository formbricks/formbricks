import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AUTH_REQUEST_BODY_LIMIT_BYTES,
  isAuthRequestBodyLimited,
} from "@/modules/auth/lib/auth-request-body-limit";
import { AUTH_REQUEST_MAX_ENTRIES } from "@/modules/auth/lib/auth-request-bounds";

// The handlers behind the routes are mocked out: what is under test is that the route FILES put the body
// guard in front of them, and the guard answers before any of these is reached. If a route lost its
// wrapper, the oversized request below would land in one of these mocks (or a real dependency that is not
// built for it) and the assertions on `handlerCalls` and the 413 would fail.
const { handlerCalls, jacksonMock, prepareDcrRequestMock } = vi.hoisted(() => ({
  handlerCalls: vi.fn(),
  jacksonMock: vi.fn(),
  prepareDcrRequestMock: vi.fn((request: Request) => Promise.resolve(request)),
}));

vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {
    handler: (request: Request) => {
      handlerCalls(request);
      return Promise.resolve(new Response("handled"));
    },
    api: {},
  },
  getDeclaredAuthPaths: () => [],
}));
vi.mock("@/modules/auth/lib/mcp-dcr-application-type", () => ({ prepareDcrRequest: prepareDcrRequestMock }));
vi.mock("@/modules/ee/auth/saml/lib/jackson", () => ({ default: jacksonMock }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/modules/auth/lib/session-revocation", () => ({ revokeSessionByToken: vi.fn() }));
vi.mock("@/modules/ee/sso/lib/sso-recovery", () => ({ completeSsoRecovery: vi.fn() }));
vi.mock("@/modules/ee/sso/lib/recovery-authorize", () => ({ cancelSsoRecovery: vi.fn() }));

type RouteModule = Record<string, unknown>;

// Every route file under /api/auth, discovered rather than listed: a new route that skips the guard
// shows up here without anyone remembering to register it.
const findRouteFiles = (dir: string, prefix = "."): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return findRouteFiles(path.join(dir, entry.name), `${prefix}/${entry.name}`);
    return /^route\.(ts|tsx|js|jsx|mjs)$/.test(entry.name) ? [`${prefix}/${entry.name}`] : [];
  });

const routeFiles = findRouteFiles(__dirname).sort();

// Read from source so a GET-only route is never counted as a passing 413 test it cannot run.
const postRouteFiles = routeFiles.filter((file) =>
  /\bPOST\b/.test(readFileSync(path.join(__dirname, file), "utf8"))
);

const loadRoute = (file: string) => import(/* @vite-ignore */ file) as Promise<RouteModule>;

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

const OVERSIZED_BYTES = AUTH_REQUEST_BODY_LIMIT_BYTES + 1;

const oversizedPost = (url: string, headers: HeadersInit = {}) =>
  new Request(url, { method: "POST", headers, body: new Uint8Array(OVERSIZED_BYTES) });

describe("/api/auth route surface", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("finds the routes it is meant to guard", () => {
    expect(routeFiles).toEqual([
      "./[...all]/route.ts",
      "./saml/authorize/route.ts",
      "./saml/callback/route.ts",
      "./saml/token/route.ts",
      "./saml/userinfo/route.ts",
      "./sso/recovery/complete/route.ts",
    ]);
  });

  describe.each(routeFiles)("%s", (file) => {
    // The first test of each file imports its route cold: the whole Better Auth graph for `[...all]` (2-3 s
    // locally), past vitest's 5 s default on CI's coverage-instrumented runners.
    test("every exported HTTP handler goes through the body guard", { timeout: 60_000 }, async () => {
      const mod = await loadRoute(file);
      const exported = HTTP_METHODS.filter((method) => method in mod);

      expect(exported.length).toBeGreaterThan(0);
      for (const method of exported) {
        expect(isAuthRequestBodyLimited(mod[method]), `${file} ${method}`).toBe(true);
      }
    });
  });

  test.each(postRouteFiles)(
    "%s POST refuses an oversized body with 413 before doing any work",
    async (file) => {
      const mod = await loadRoute(file);
      expect(typeof mod.POST).toBe("function");
      const post = mod.POST as (request: Request) => Promise<Response>;
      const url = `http://localhost/api/auth/${file
        .replace(/^\.\/|\/route\.ts$/g, "")
        .replace("[...all]", "oauth2/register")}`;

      for (const request of [
        oversizedPost(url),
        oversizedPost(url, { "content-length": String(OVERSIZED_BYTES) }),
      ]) {
        const response = await post(request);
        expect(response.status).toBe(413);
      }
      expect(handlerCalls).not.toHaveBeenCalled();
      expect(jacksonMock).not.toHaveBeenCalled();
      expect(prepareDcrRequestMock).not.toHaveBeenCalled();
    }
  );

  test.each(postRouteFiles)(
    "%s POST refuses a JSON body with an over-wide array with 400 before doing any work",
    async (file) => {
      const mod = await loadRoute(file);
      const post = mod.POST as (request: Request) => Promise<Response>;
      const url = `http://localhost/api/auth/${file
        .replace(/^\.\/|\/route\.ts$/g, "")
        .replace("[...all]", "oauth2/register")}`;

      const response = await post(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contacts: Array(AUTH_REQUEST_MAX_ENTRIES + 1).fill(1) }),
        })
      );

      expect(response.status).toBe(400);
      expect(handlerCalls).not.toHaveBeenCalled();
      expect(jacksonMock).not.toHaveBeenCalled();
      expect(prepareDcrRequestMock).not.toHaveBeenCalled();
    }
  );

  test.each(postRouteFiles)(
    "%s POST refuses a form body with too many distinct parameters with 400 before doing any work",
    async (file) => {
      const mod = await loadRoute(file);
      const post = mod.POST as (request: Request) => Promise<Response>;
      const url = `http://localhost/api/auth/${file
        .replace(/^\.\/|\/route\.ts$/g, "")
        .replace("[...all]", "oauth2/authorize")}`;
      const params = Array.from({ length: AUTH_REQUEST_MAX_ENTRIES + 1 }, (_, index) => `p${index}=`);

      const response = await post(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: params.join("&"),
        })
      );

      expect(response.status).toBe(400);
      expect(handlerCalls).not.toHaveBeenCalled();
      expect(jacksonMock).not.toHaveBeenCalled();
    }
  );

  // The guard counts form fields only for a form media type; the token route must not then read a
  // multipart body that names the form type in a parameter, or its fields would go uncounted.
  test("the SAML token route refuses a multipart body disguised as a form before jackson sees it", async () => {
    const { POST } = (await loadRoute("./saml/token/route.ts")) as {
      POST: (request: Request) => Promise<Response>;
    };
    const fields = Array.from(
      { length: AUTH_REQUEST_MAX_ENTRIES + 1 },
      (_, index) => `--x\r\nContent-Disposition: form-data; name="f${index}"\r\n\r\nv\r\n`
    ).join("");

    const response = await POST(
      new Request("http://localhost/api/auth/saml/token", {
        method: "POST",
        headers: { "content-type": 'multipart/form-data; boundary=x; p="application/x-www-form-urlencoded"' },
        body: `${fields}--x--\r\n`,
      })
    );

    expect(response.status).toBe(415);
    expect(jacksonMock).not.toHaveBeenCalled();
  });

  test.each([
    ["./[...all]/route.ts", "oauth2/authorize"],
    ["./saml/token/route.ts", "saml/token"],
  ])("%s refuses a Content-Type listing several media types before any handler", async (file, routePath) => {
    const { POST } = (await loadRoute(file)) as { POST: (request: Request) => Promise<Response> };
    const fields = Array.from({ length: AUTH_REQUEST_MAX_ENTRIES + 1 }, (_, index) => `k${index}=1`).join(
      "&"
    );

    for (const contentType of [
      "text/plain, application/x-www-form-urlencoded",
      "application/x-www-form-urlencoded; a=b, multipart/form-data; boundary=x",
    ]) {
      const response = await POST(
        new Request(`http://localhost/api/auth/${routePath}`, {
          method: "POST",
          headers: { "content-type": contentType },
          body: fields,
        })
      );

      expect(response.status).toBe(415);
    }
    expect(handlerCalls).not.toHaveBeenCalled();
    expect(jacksonMock).not.toHaveBeenCalled();
  });

  // A hybrid type reads as JSON to better-call and as a form to oauth-provider; multipart reaches the SAML
  // routes' formData() uncounted. Every route refuses both before its handler, jackson or the DCR step runs.
  test.each(postRouteFiles)(
    "%s POST refuses a body that is not plain JSON or a form with 415",
    async (file) => {
      const mod = await loadRoute(file);
      const post = mod.POST as (request: Request) => Promise<Response>;
      const url = `http://localhost/api/auth/${file.replace(/^\.\/|\/route\.ts$/g, "").replace("[...all]", "oauth2/token")}`;

      for (const contentType of [
        "application/x-www-form-urlencoded+json",
        "multipart/form-data; boundary=x",
      ]) {
        const response = await post(
          new Request(url, {
            method: "POST",
            headers: { "content-type": contentType },
            body: '{"grant_type":"x","z":"a&a&a"}',
          })
        );

        expect(response.status, contentType).toBe(415);
      }
      expect(handlerCalls).not.toHaveBeenCalled();
      expect(jacksonMock).not.toHaveBeenCalled();
      expect(prepareDcrRequestMock).not.toHaveBeenCalled();
    }
  );

  describe("the SAML callback, at the same boundary", () => {
    const callback = (bytes: number) =>
      new Request("http://localhost/api/auth/saml/callback", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new Uint8Array(bytes),
      });

    test("a body of exactly the limit reaches the handler", async () => {
      const { POST } = await loadRoute("./saml/callback/route.ts");

      const response = await (POST as (request: Request) => Promise<Response>)(
        callback(AUTH_REQUEST_BODY_LIMIT_BYTES)
      );

      // Not 413: the request reached the handler, which answers 403 because the licence mock has no SAML.
      expect(response.status).toBe(403);
      expect(jacksonMock).toHaveBeenCalledTimes(1);
    });

    test("one byte more is refused before jackson sees it", async () => {
      const { POST } = await loadRoute("./saml/callback/route.ts");

      const response = await (POST as (request: Request) => Promise<Response>)(
        callback(AUTH_REQUEST_BODY_LIMIT_BYTES + 1)
      );

      expect(response.status).toBe(413);
      expect(jacksonMock).not.toHaveBeenCalled();
    });
  });

  describe("the catch-all, at the boundary", () => {
    const register = (body: Uint8Array<ArrayBuffer>) =>
      new Request("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });

    test("a body of exactly the limit reaches the DCR preprocessing and Better Auth with its bytes intact", async () => {
      const { POST } = await loadRoute("./[...all]/route.ts");
      const body = new Uint8Array(AUTH_REQUEST_BODY_LIMIT_BYTES).fill(99);

      const response = await (POST as (request: Request) => Promise<Response>)(register(body));

      expect(response.status).toBe(200);
      expect(prepareDcrRequestMock).toHaveBeenCalledTimes(1);
      expect(handlerCalls).toHaveBeenCalledTimes(1);
      const forwarded = handlerCalls.mock.calls[0][0] as Request;
      expect(new Uint8Array(await forwarded.arrayBuffer())).toEqual(body);
    });

    test("one byte more is refused before the DCR preprocessing sees it", async () => {
      const { POST } = await loadRoute("./[...all]/route.ts");

      const response = await (POST as (request: Request) => Promise<Response>)(
        register(new Uint8Array(AUTH_REQUEST_BODY_LIMIT_BYTES + 1))
      );

      expect(response.status).toBe(413);
      expect(prepareDcrRequestMock).not.toHaveBeenCalled();
      expect(handlerCalls).not.toHaveBeenCalled();
    });
  });
});
