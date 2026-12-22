import { prisma } from "@/lib/__mocks__/database";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { isRouteAllowedForDomain } from "@/app/middleware/endpoint-validator";
import { FORMBRICKS_CLIENT_IP_HEADER } from "@/lib/utils/client-ip";
import { INGEST_REQUEST_BODY_LIMIT_BYTES, config, proxy } from "./proxy";

const { mockGetProxySession, mockIsPublicDomainConfigured, mockIsRequestFromPublicDomain } = vi.hoisted(
  () => ({
    mockGetProxySession: vi.fn(),
    mockIsPublicDomainConfigured: vi.fn(),
    mockIsRequestFromPublicDomain: vi.fn(),
  })
);

vi.mock("@/modules/auth/lib/proxy-session", () => ({
  getProxySession: mockGetProxySession,
}));

vi.mock("@/app/middleware/domain-utils", () => ({
  isPublicDomainConfigured: mockIsPublicDomainConfigured,
  isRequestFromPublicDomain: mockIsRequestFromPublicDomain,
}));

vi.mock("@/app/middleware/endpoint-validator", () => ({
  isAuthProtectedRoute: (url: string) => url.startsWith("/environments"),
  isRouteAllowedForDomain: vi.fn(() => true),
}));

vi.mock("@/lib/constants", () => ({
  TRUSTED_PROXY_HOP_COUNT: 1,
  WEBAPP_URL: "http://localhost:3000",
  // What lib/csp/request-csp.ts reads: a production instance with no optional integrations.
  E2E_TESTING: false,
  FORMBRICKS_APP_URL: "https://app.formbricks.com",
  IS_DEVELOPMENT: false,
  IS_FORMBRICKS_CLOUD: false,
  IS_FORMBRICKS_SURVEYS_CONFIGURED: false,
  IS_PRODUCTION: true,
  S3_BUCKET_NAME: undefined,
  S3_ENDPOINT_URL: undefined,
  S3_FORCE_PATH_STYLE: false,
  S3_REGION: undefined,
  SENTRY_DSN: undefined,
}));

vi.mock("@/lib/utils/url", () => ({
  getValidatedCallbackUrl: (url: string | null, webAppUrl: string) => {
    if (!url) {
      return null;
    }

    try {
      const parsedWebAppUrl = new URL(webAppUrl);
      const parsedUrl = new URL(url, parsedWebAppUrl.origin);
      return parsedUrl.origin === parsedWebAppUrl.origin ? parsedUrl.toString() : null;
    } catch {
      return null;
    }
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

describe("proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsPublicDomainConfigured.mockReturnValue(false);
    mockIsRequestFromPublicDomain.mockReturnValue(false);
  });

  test.each([
    { split: true, publicHost: true, suffix: "secret-token", status: 200 },
    { split: true, publicHost: false, suffix: "secret-token", status: 404 },
    { split: true, publicHost: true, suffix: "regenerate", status: 404 },
    { split: true, publicHost: false, suffix: "regenerate", status: 200 },
    { split: false, publicHost: false, suffix: "secret-token", status: 200 },
    { split: false, publicHost: false, suffix: "regenerate", status: 200 },
  ])(
    "routes webhook $suffix with split=$split publicHost=$publicHost",
    async ({ split, publicHost, suffix, status }) => {
      const actual = await vi.importActual<typeof import("@/app/middleware/endpoint-validator")>(
        "@/app/middleware/endpoint-validator"
      );
      vi.mocked(isRouteAllowedForDomain).mockImplementation(actual.isRouteAllowedForDomain);
      mockIsPublicDomainConfigured.mockReturnValue(split);
      mockIsRequestFromPublicDomain.mockReturnValue(publicHost);

      const response = await proxy(
        new NextRequest(`https://formbricks.example.com/api/v3/workflows/workflow123/webhook/${suffix}`, {
          method: "POST",
        })
      );
      expect(response.status).toBe(status);
    }
  );

  test("redirects unauthenticated protected routes to login with callbackUrl", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/environments/test"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fenvironments%2Ftest"
    );
  });

  describe("root path without a session", () => {
    test("redirects to login before any page renders", async () => {
      mockGetProxySession.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue({ id: "user-1" } as never);

      const response = await proxy(new NextRequest("http://localhost:3000/"));

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("http://localhost:3000/auth/login");
    });

    test("redirects a fresh instance to the setup intro", async () => {
      mockGetProxySession.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);

      const response = await proxy(new NextRequest("http://localhost:3000/"));

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("http://localhost:3000/setup/intro");
    });

    test("still rejects an invalid callback URL", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await proxy(
        new NextRequest("http://localhost:3000/?callbackUrl=https%3A%2F%2Fevil.example")
      );

      expect(response.status).toBe(400);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    test("lets a signed-in user through to the page", async () => {
      mockGetProxySession.mockResolvedValue({ userId: "user-1", expires: new Date(Date.now() + 60_000) });

      const response = await proxy(new NextRequest("http://localhost:3000/"));

      expect(response.headers.get("location")).toBeNull();
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });
  });

  // ENG-3788
  describe("session lookup", () => {
    test.each([
      ["a v3 API call", "http://localhost:3000/api/v3/surveys"],
      ["an SDK client API call", "http://localhost:3000/api/v1/client/workspace-1/environment"],
      ["a link survey", "http://localhost:3000/s/survey-1"],
      ["the login page", "http://localhost:3000/auth/login"],
    ])("does not query the session for %s", async (_label, url) => {
      const response = await proxy(new NextRequest(url));

      expect(mockGetProxySession).not.toHaveBeenCalled();
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    });

    test.each([
      ["a protected route", "http://localhost:3000/environments/test"],
      ["the root path", "http://localhost:3000/"],
      [
        "a request carrying a callbackUrl",
        "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fenvironments%2Ftest",
      ],
    ])("queries the session for %s", async (_label, url) => {
      mockGetProxySession.mockResolvedValue({ userId: "user-1", expires: new Date(Date.now() + 60_000) });

      await proxy(new NextRequest(url));

      expect(mockGetProxySession).toHaveBeenCalledTimes(1);
    });

    test("refuses an invalid callbackUrl on a public route without querying the session", async () => {
      const response = await proxy(
        new NextRequest("http://localhost:3000/auth/login?callbackUrl=https%3A%2F%2Fevil.example")
      );

      expect(response.status).toBe(400);
      expect(mockGetProxySession).not.toHaveBeenCalled();
    });

    test("still sends a signed-out visitor of a protected route to login when its callbackUrl is invalid", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await proxy(
        new NextRequest("http://localhost:3000/environments/test?callbackUrl=https%3A%2F%2Fevil.example")
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toMatch(/^http:\/\/localhost:3000\/auth\/login\?callbackUrl=/);
    });
  });

  test("rewrites ID-free marketing links to the single marketing-links route, keeping the query", async () => {
    mockGetProxySession.mockResolvedValue({ userId: "user-1", expires: new Date(Date.now() + 60_000) });

    const response = await proxy(new NextRequest("http://localhost:3000/contacts/segments?utm_source=x"));

    expect(response.headers.get("x-middleware-rewrite")).toBe(
      "http://localhost:3000/marketing-links/contacts/segments?utm_source=x"
    );
  });

  test("does not rewrite paths that only share a prefix with a marketing link", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/billing-confirmation"));

    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  test("rejects invalid callback URLs", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest("http://localhost:3000/auth/login?callbackUrl=https%3A%2F%2Fevil.example")
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid callback URL" });
  });

  test("rejects callback URLs that only match the hostname on a different port", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest(
        "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A4000%2Fenvironments%2Ftest"
      )
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid callback URL" });
  });

  test("redirects authenticated callback requests to the callback URL", async () => {
    mockGetProxySession.mockResolvedValue({
      userId: "user-1",
      expires: new Date(Date.now() + 60_000),
    });

    const response = await proxy(
      new NextRequest(
        "http://localhost:3000/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fenvironments%2Ftest"
      )
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/environments/test");
  });

  test("sets the active-workspace cookie from a /workspaces/[workspaceId] path", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(new NextRequest("http://localhost:3000/workspaces/ws-123/surveys"));

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-123");
  });

  test("does not set the active-workspace cookie on non-workspace paths", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const response = await proxy(
      new NextRequest("http://localhost:3000/organizations/org-1/settings/general")
    );

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("does not re-set the active-workspace cookie when the request already carries the same value", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-123/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("updates the active-workspace cookie when navigating to a different workspace", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-456/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-456");
  });

  test.each([
    ["next-router-prefetch"],
    ["next-router-segment-prefetch"],
    ["next-instant-navigation-testing-prefetch"],
  ])("leaves the active-workspace cookie alone on a %s request", async (prefetchHeader) => {
    mockGetProxySession.mockResolvedValue(null);

    // The router keeps prefetching the links of a tree it rendered earlier, so after a workspace is
    // deleted it still prefetches that workspace's links. Honouring one would overwrite the
    // surviving workspace the delete action stored with a workspace that no longer exists.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-deleted/settings/workspace/tags", {
      headers: { [prefetchHeader]: "1" },
    });
    request.cookies.set("formbricks-workspace-id", "ws-surviving");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("still sets the active-workspace cookie on a client-side navigation to a workspace", async () => {
    mockGetProxySession.mockResolvedValue(null);

    // A soft navigation is an RSC request too; only the prefetch headers separate it from a
    // prefetch, so excluding prefetches must not stop the cookie from following a real route change.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-456/surveys", {
      headers: { rsc: "1", "next-router-state-tree": "%5B%22%22%5D" },
    });
    request.cookies.set("formbricks-workspace-id", "ws-123");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-456");
  });

  test("sets the active-organization cookie from an /organizations/[organizationId] path", async () => {
    mockGetProxySession.mockResolvedValue({
      userId: "user-1",
      expires: new Date(Date.now() + 60_000),
    });

    // An organization with no workspace lands here; without this cookie, account settings would
    // follow the workspace cookie back into the previously visited organization.
    const request = new NextRequest("http://localhost:3000/organizations/org-2/landing");
    request.cookies.set("formbricks-workspace-id", "ws-of-org-1");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")?.value).toBe("org-2");
    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("does not re-set the active-organization cookie when the request already carries the same value", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/organizations/org-2/settings/general");
    request.cookies.set("formbricks-organization-id", "org-2");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
  });

  test("clears the active-organization cookie when a workspace is visited", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/workspaces/ws-1/surveys");
    request.cookies.set("formbricks-organization-id", "org-2");

    const response = await proxy(request);

    // A deletion is a Set-Cookie with an empty value that has already expired.
    expect(response.cookies.get("formbricks-organization-id")?.value).toBe("");
    expect(response.cookies.get("formbricks-workspace-id")?.value).toBe("ws-1");
  });

  test("writes no organization cookie on a workspace request whose cookies are already current", async () => {
    mockGetProxySession.mockResolvedValue(null);

    // A Set-Cookie on a server-action POST forces a router refresh; with no organization cookie to
    // clear and the workspace cookie unchanged, the response must not carry one.
    const request = new NextRequest("http://localhost:3000/workspaces/ws-1/surveys");
    request.cookies.set("formbricks-workspace-id", "ws-1");

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
    expect(response.cookies.get("formbricks-workspace-id")).toBeUndefined();
  });

  test("leaves the active-organization cookie alone on a prefetch", async () => {
    mockGetProxySession.mockResolvedValue(null);

    const request = new NextRequest("http://localhost:3000/organizations/org-2/settings/general", {
      headers: { "next-router-prefetch": "1" },
    });

    const response = await proxy(request);

    expect(response.cookies.get("formbricks-organization-id")).toBeUndefined();
  });

  test("overwrites a caller-supplied private IP header with the canonical trusted hop", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/sign-in/email", {
      headers: {
        [FORMBRICKS_CLIENT_IP_HEADER]: "198.51.100.99",
        "x-forwarded-for": "198.51.100.10, 203.0.113.7:54321",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get(`x-middleware-request-${FORMBRICKS_CLIENT_IP_HEADER}`)).toBe("203.0.113.7");
    expect(response.headers.get(FORMBRICKS_CLIENT_IP_HEADER)).toBeNull();
  });

  test("removes a caller-supplied private IP header when trusted-hop resolution fails", async () => {
    mockGetProxySession.mockResolvedValue(null);
    const request = new NextRequest("http://localhost:3000/api/auth/sign-in/email", {
      headers: {
        [FORMBRICKS_CLIENT_IP_HEADER]: "198.51.100.99",
        "x-forwarded-for": "not-an-ip",
      },
    });

    const response = await proxy(request);

    expect(response.headers.get(`x-middleware-request-${FORMBRICKS_CLIENT_IP_HEADER}`)).toBeNull();
    expect(response.headers.get("x-middleware-override-headers")?.split(",")).not.toContain(
      FORMBRICKS_CLIENT_IP_HEADER
    );
    expect(response.headers.get(FORMBRICKS_CLIENT_IP_HEADER)).toBeNull();
  });

  // The page CSP is built per request around a nonce, which Next reads from the request's policy and
  // puts on the scripts and styles it renders. Without it, the policy needs 'unsafe-inline'.
  describe("Content-Security-Policy", () => {
    const getPolicy = (response: Response) => response.headers.get("content-security-policy") ?? "";
    const getNonce = (policy: string) => /'nonce-([^']+)'/.exec(policy)?.[1];

    test("gives each page request its own nonce, on the response and the request Next renders", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const first = await proxy(new NextRequest("http://localhost:3000/auth/login"));
      const second = await proxy(new NextRequest("http://localhost:3000/auth/login"));

      const nonce = getNonce(getPolicy(first));
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(getNonce(getPolicy(second))).not.toBe(nonce);
      expect(first.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
      expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(getPolicy(first));
    });

    test("allows no inline script or style element and no whole scheme on the login page", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const policy = getPolicy(await proxy(new NextRequest("http://localhost:3000/auth/login")));
      const directives = new Map(
        policy.split(";").map((part) => {
          const [name, ...sources] = part.trim().split(/\s+/);
          return [name, sources];
        })
      );

      expect(directives.get("script-src")).toEqual(expect.arrayContaining(["'strict-dynamic'"]));
      for (const name of ["script-src", "style-src"]) {
        expect(directives.get(name), name).not.toContain("'unsafe-inline'");
      }
      for (const [name, sources] of directives) {
        expect(sources, name).not.toContain("https:");
        expect(sources, name).not.toContain("*");
      }
      expect(directives.get("object-src")).toEqual(["'none'"]);
    });

    test("sends the Trusted Types policy beside the enforced one, for the browser only", async () => {
      const response = await proxy(new NextRequest("http://localhost:3000/auth/login"));
      expect(response.headers.get("content-security-policy-report-only")).toBe(
        "require-trusted-types-for 'script'"
      );
      // Next would take the nonce from a request header of this name.
      const forged = await proxy(
        new NextRequest("http://localhost:3000/auth/login", {
          headers: { "content-security-policy-report-only": "script-src 'nonce-chosen'" },
        })
      );
      expect(forged.headers.get("x-middleware-override-headers")).not.toContain("report-only");
    });

    test("overwrites a nonce or policy the caller sends", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await proxy(
        new NextRequest("http://localhost:3000/auth/login", {
          headers: { "x-nonce": "chosen", "content-security-policy": "script-src 'nonce-chosen'" },
        })
      );

      expect(response.headers.get("x-middleware-request-x-nonce")).not.toBe("chosen");
      expect(response.headers.get("x-middleware-request-content-security-policy")).not.toContain("chosen");
    });

    test("puts the policy on redirects too", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await proxy(new NextRequest("http://localhost:3000/environments/test"));

      expect(response.status).toBe(307);
      expect(getPolicy(response)).toMatch(/script-src [^;]*'nonce-/);
    });

    test("leaves uploaded files to their own policy from next.config", async () => {
      mockGetProxySession.mockResolvedValue(null);

      const response = await proxy(new NextRequest("http://localhost:3000/storage/ws1/public/a--fid--1.png"));

      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(response.headers.get("x-middleware-request-content-security-policy")).toBeNull();
    });
  });

  describe("PostHog /ingest body limit", () => {
    const ingest = (path: string, headers: Record<string, string>) =>
      proxy(new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers }));

    test("refuses a declared body over the limit with 413", async () => {
      const response = await ingest("/ingest/s/", {
        "content-length": String(INGEST_REQUEST_BODY_LIMIT_BYTES + 1),
      });

      expect(response.status).toBe(413);
    });

    test("refuses a Content-Length that does not parse with 413", async () => {
      const response = await ingest("/ingest/e/", { "content-length": "lots" });

      expect(response.status).toBe(413);
    });

    test.each(["/ingest/e/", "/INGEST/e", "/InGeSt/batch", "/Ingest"])(
      "refuses a body of undeclared length to %s with 411",
      async (path) => {
        // Next's rewrite matches any case of the path, so the bound has to as well.
        const response = await ingest(path, { "transfer-encoding": "chunked" });

        expect(response.status).toBe(411);
      }
    );

    test("forwards a body up to the limit", async () => {
      mockGetProxySession.mockResolvedValue(null);
      const response = await ingest("/ingest/e/", {
        "content-length": String(INGEST_REQUEST_BODY_LIMIT_BYTES),
      });

      expect(response.headers.get("x-middleware-next")).toBe("1");
    });

    test.each(["/ingestion", "/api/v1/management/responses"])(
      "leaves %s to its own route's limits",
      async (path) => {
        mockGetProxySession.mockResolvedValue(null);
        const response = await ingest(path, { "transfer-encoding": "chunked" });

        expect(response.headers.get("x-middleware-next")).toBe("1");
      }
    );
  });
});

describe("proxy matcher", () => {
  test.each([
    "/api/auth/sign-in/email",
    "/api/auth/sso-recovery/request",
    "/api/auth/sso-recovery/consume/token",
    "/api/v1/client/workspace-1/responses",
    "/api/v2/client/workspace-1/responses",
  ])("includes client-IP consumer %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  test.each(["/jsonresponse", "/iconscustom", "/publicapi/foo"])(
    "includes dynamic route with asset-like prefix %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    }
  );

  // The logged-out root redirect runs in proxy, so it only holds while the matcher covers `/`.
  test("includes the root path", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/" })).toBe(true);
  });

  test("includes server-action requests", () => {
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "/workspaces/workspace-1/surveys",
        headers: { "next-action": "server-action-id" },
      })
    ).toBe(true);
  });

  test.each(["/_next/static/chunks/app.js", "/_next/image", "/images/logo.svg", "/favicon.ico"])(
    "excludes static asset %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    }
  );
});
