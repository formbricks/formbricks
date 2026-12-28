import { mockGetProxySession, resetProxyMocks } from "./__mocks__/proxy-setup";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test } from "vitest";
import { FORMBRICKS_CLIENT_IP_HEADER } from "@/lib/utils/client-ip";
import { INGEST_REQUEST_BODY_LIMIT_BYTES, config, proxy } from "./proxy";

describe("proxy", () => {
  beforeEach(resetProxyMocks);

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

    test("allows images from any host on the invite page only with a session cookie", async () => {
      const getImgSrc = async (headers: Record<string, string>) =>
        /img-src ([^;]*)/
          .exec(
            getPolicy(await proxy(new NextRequest("http://localhost:3000/invite?token=t", { headers })))
          )?.[1]
          .split(" ");

      expect(await getImgSrc({})).not.toContain("https:");
      expect(await getImgSrc({ cookie: "formbricks.session_token=signed" })).toContain("https:");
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
