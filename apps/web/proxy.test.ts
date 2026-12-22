import {
  mockGetProxySession,
  mockIsPublicDomainConfigured,
  mockIsRequestFromPublicDomain,
} from "./__mocks__/proxy-setup";
import { prisma } from "@/lib/__mocks__/database";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { isRouteAllowedForDomain } from "@/app/middleware/endpoint-validator";
import { proxy } from "./proxy";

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
});
