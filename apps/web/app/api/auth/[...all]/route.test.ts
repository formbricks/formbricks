import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { getBetterAuthRequestContext } from "@/modules/auth/lib/better-auth-request-context";
import { recordDeletionCandidate, recordPostCommit } from "@/modules/auth/lib/post-commit-outcome";
import { GET, POST } from "./route";

// Mock the BA instance + the SSO request-context wrapper so the route's delegation can be asserted
// without the real auth graph. The wrapper's own AsyncLocalStorage behavior is covered in
// sso-request-context's tests + the cutover integration check (runbook §4); here we assert the route
// runs `auth.handler` INSIDE `runWithSsoRequestContext` for both verbs.
//
// The observability context (`better-auth-request-context` + `better-auth-path-label`) is deliberately
// NOT mocked: what needs proving is that this route wires them correctly, and a mock of either would
// assert the test's own arrangement instead. `api` mirrors the shape route.ts reads the label
// vocabulary from — each endpoint function carries its declared path.
const { handlerMock, runWithCtxMock, authContextMock, retryCleanupMock, settleMock } = vi.hoisted(() => ({
  // Parameter declared even though the body ignores it: `mock.calls` is typed from the signature, so
  // without it `calls[0]` is a zero-length tuple and every `calls[0][0]` read below is a type error.
  handlerMock: vi.fn((_request: Request) => Promise.resolve(new Response("ok", { status: 200 }))),
  runWithCtxMock: vi.fn((fn: () => unknown) => fn()),
  // The two things the route reads off `auth.$context` to diagnose the OAuth state cookie (ENG-6692).
  authContextMock: vi.fn(() =>
    Promise.resolve({
      secret: "eng-6692-route-test-secret-0123456789abcdef",
      createAuthCookie: (name: string) => ({ name: `formbricks.${name}` }),
      authCookies: {
        sessionToken: { name: "formbricks.session_token", attributes: { path: "/", httpOnly: true } },
        sessionData: { name: "formbricks.session_data", attributes: { path: "/", httpOnly: true } },
        dontRememberToken: { name: "formbricks.dont_remember", attributes: { path: "/", httpOnly: true } },
      },
    })
  ),
  retryCleanupMock: vi.fn((_userId: string) => Promise.resolve(false)),
  settleMock: vi.fn((_user: { id: string }) => Promise.resolve<unknown>(undefined)),
}));

vi.mock("@/modules/auth/lib/auth", () => {
  const api = {
    getSession: { path: "/get-session" },
    signInEmail: { path: "/sign-in/email" },
    resetPassword: { path: "/reset-password" },
    deleteUser: { path: "/delete-user" },
    deleteUserCallback: { path: "/delete-user/callback" },
    resetPasswordCallback: { path: "/reset-password/:token" },
    // The OAuth callback Better Auth really declares (`api/routes/callback.mjs`). Present here so the
    // label vocabulary matches production: without it `callback` is not a known first segment and a
    // pinned SSO callback would label `unknown` in this suite while labelling correctly in the app.
    callbackOAuth: { path: "/callback/:id" },
    // A nullish entry, deliberately. The label vocabulary is built at MODULE LOAD from this object,
    // so `endpoint.path` on a null would throw there and take down every `/api/auth/*` request — the
    // route, not just the tag. Importing this file at all is what asserts it does not.
    nullishEndpoint: null,
  };
  return {
    auth: {
      handler: handlerMock,
      api,
      get $context() {
        return authContextMock();
      },
    },
    // The real accessor's shape, over this registry: the route builds its label vocabulary from it.
    getDeclaredAuthPaths: () =>
      Object.values(api).map((endpoint) => (endpoint as { path?: string } | null)?.path),
  };
});
vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), withContext: vi.fn() },
}));
vi.mock("@/modules/account/lib/better-auth-account-deletion", () => ({
  settleAccountDeletionWithoutHook: settleMock,
}));
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  retrySessionCacheCleanup: retryCleanupMock,
}));
vi.mock("@/modules/ee/sso/lib/sso-request-context", () => ({
  runWithSsoRequestContext: runWithCtxMock,
}));

// NOTE on assertions below: a Request must never be asserted with `toHaveBeenCalledWith`. Request state
// lives in internal slots, so it has no own properties and ANY two Request objects compare deep-equal
// under vitest — such an assertion passes even when the handler was called with a completely different
// URL. Assert identity (`toBe`) for pass-through, and read `.url` off the recorded call for a rewrite.
describe("[...all] Better Auth route (ENG-1054 cutover)", () => {
  beforeEach(() => {
    handlerMock.mockClear();
    runWithCtxMock.mockClear();
  });

  test("GET delegates to auth.handler within the SSO request context", async () => {
    const request = new Request("http://localhost/api/auth/get-session");
    // Record ordering so we prove auth.handler runs INSIDE the wrapper (not merely that both ran) —
    // that's the cutover regression: a bare handler would make new-SSO-user sign-ups throw.
    const calls: string[] = [];
    runWithCtxMock.mockImplementationOnce(async (fn: () => unknown) => {
      calls.push("wrapper:start");
      const response = await fn();
      calls.push("wrapper:end");
      return response;
    });
    handlerMock.mockImplementationOnce(() => {
      calls.push("handler");
      return Promise.resolve(new Response("ok", { status: 200 }));
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(runWithCtxMock).toHaveBeenCalledTimes(1);
    expect(handlerMock.mock.calls[0][0]).toBe(request);
    expect(calls).toEqual(["wrapper:start", "handler", "wrapper:end"]);
  });

  test("POST delegates to auth.handler within the SSO request context", async () => {
    const request = new Request("http://localhost/api/auth/sign-in/email", { method: "POST" });
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(runWithCtxMock).toHaveBeenCalledTimes(1);
    expect(handlerMock.mock.calls[0][0]).toBe(request);
  });

  test("GET and POST share the single wrapped handler", () => {
    expect(GET).toBe(POST);
  });
});

// ENG-2259: the Sentry capture in better-auth-observability.ts reads this context, so if the route
// stops opening it the fault reports with no endpoint again — exactly the state that left
// FORMBRICKS-183 untriageable at ~242 events.
describe("[...all] Better Auth route — observability context (ENG-2259)", () => {
  beforeEach(() => {
    handlerMock.mockClear();
    runWithCtxMock.mockClear();
  });

  const captureContextDuringHandler = async (request: Request) => {
    let seen: ReturnType<typeof getBetterAuthRequestContext>;
    handlerMock.mockImplementationOnce(() => {
      seen = getBetterAuthRequestContext();
      return Promise.resolve(new Response("ok", { status: 200 }));
    });
    await POST(request);
    return seen;
  };

  test("exposes the endpoint label and method to the handler", async () => {
    const seen = await captureContextDuringHandler(
      new Request("http://localhost/api/auth/sign-in/email", { method: "POST" })
    );

    expect(seen).toEqual({ path: "/sign-in/email", method: "POST" });
  });

  test("never exposes the token from /reset-password/:token", async () => {
    const token = "faketokenfaketokenfaketoken00001";

    const seen = await captureContextDuringHandler(
      new Request(`http://localhost/api/auth/reset-password/${token}`, { method: "POST" })
    );

    // The endpoint is still identified; the credential in its path is not carried anywhere.
    expect(seen).toEqual({ path: "/reset-password/*", method: "POST" });
    expect(JSON.stringify(seen)).not.toContain(token);
  });

  // The label is derived from the MAPPED request, so a pinned SSO callback reports the endpoint that
  // actually ran. Labelling the raw URL would file it under `/oauth2/*` — the MCP OAuth
  // authorization-server facet — which is the one bucket it must never be confused with (ENG-2343).
  test("labels a pinned SSO callback as the endpoint that ran, not as MCP OAuth", async () => {
    const seen = await captureContextDuringHandler(
      new Request("http://localhost/api/auth/oauth2/callback/openid?code=abc&state=xyz", {
        method: "POST",
      })
    );

    expect(seen).toEqual({ path: "/callback/*", method: "POST" });
  });
});

/**
 * ENG-6692: a `state_security_mismatch` is four causes behind one throw, and the logger that captures it is
 * synchronous, so the route diagnoses the callback's state cookie before the handler runs and carries the
 * label in the request context. The classification itself is covered in oauth-state-cookie-diagnosis's
 * tests; what needs proving here is that the route reads the right cookie and secret, only on a callback,
 * and that the diagnosis can never be what fails a sign-in.
 */
describe("[...all] Better Auth route — OAuth state cookie diagnosis (ENG-6692)", () => {
  const SECRET = "eng-6692-route-test-secret-0123456789abcdef";
  const sign = (value: string, secret: string) =>
    encodeURIComponent(`${value}.${createHmac("sha256", secret).update(value).digest("base64")}`);

  beforeEach(() => {
    handlerMock.mockClear();
    authContextMock.mockClear();
  });

  const contextDuringHandler = async (request: Request) => {
    let seen: ReturnType<typeof getBetterAuthRequestContext>;
    handlerMock.mockImplementationOnce(() => {
      seen = getBetterAuthRequestContext();
      return Promise.resolve(new Response("ok", { status: 200 }));
    });
    await GET(request);
    return seen;
  };

  test("diagnoses the state cookie of an OAuth callback", async () => {
    const seen = await contextDuringHandler(
      new Request("http://localhost/api/auth/callback/google?code=abc&state=state-1", {
        headers: { cookie: `formbricks.state=${sign("state-1", "a-different-replica-secret-0123456789")}` },
      })
    );

    expect(seen).toEqual({ path: "/callback/*", method: "GET", oauthStateCookie: "signature_invalid" });
  });

  test("reads the cookie with the secret Better Auth signs it with", async () => {
    const seen = await contextDuringHandler(
      new Request("http://localhost/api/auth/callback/google?code=abc&state=state-1", {
        headers: { cookie: `formbricks.state=${sign("state-1", SECRET)}` },
      })
    );

    expect(seen?.oauthStateCookie).toBe("matches");
  });

  test("diagnoses the pinned SSO callback too", async () => {
    const seen = await contextDuringHandler(
      new Request("http://localhost/api/auth/oauth2/callback/openid?code=abc&state=state-1")
    );

    expect(seen).toEqual({ path: "/callback/*", method: "GET", oauthStateCookie: "absent" });
  });

  // A form_post callback is redirected to the GET callback before any state check, so it has nothing to
  // diagnose; the GET it turns into is diagnosed instead.
  test("does not diagnose a POST callback", async () => {
    let seen: ReturnType<typeof getBetterAuthRequestContext>;
    handlerMock.mockImplementationOnce(() => {
      seen = getBetterAuthRequestContext();
      return Promise.resolve(new Response("ok", { status: 200 }));
    });

    await POST(
      new Request("http://localhost/api/auth/callback/google?code=abc&state=state-1", { method: "POST" })
    );

    expect(seen).toEqual({ path: "/callback/*", method: "POST" });
    expect(authContextMock).not.toHaveBeenCalled();
  });

  test("leaves every other endpoint alone, even one carrying a state parameter", async () => {
    const seen = await contextDuringHandler(
      new Request("http://localhost/api/auth/get-session?state=state-1", {
        headers: { cookie: `formbricks.state=${sign("state-1", SECRET)}` },
      })
    );

    expect(seen).toEqual({ path: "/get-session", method: "GET" });
    expect(authContextMock).not.toHaveBeenCalled();
  });

  test("still signs the user in when the diagnosis itself fails", async () => {
    authContextMock.mockRejectedValueOnce(new Error("context unavailable"));

    const seen = await contextDuringHandler(
      new Request("http://localhost/api/auth/callback/google?code=abc&state=state-1")
    );

    expect(handlerMock).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ path: "/callback/*", method: "GET" });
    // Never silently: a diagnosis that breaks for good would otherwise just stop tagging events.
    expect(logger.warn).toHaveBeenCalledWith(expect.anything(), "OAuth state cookie diagnosis failed");
  });
});

/**
 * The pinned SSO callback URL (ENG-2343). `redirectURI` makes Better Auth advertise
 * `/api/auth/oauth2/callback/{providerId}` — the URL customer IdPs have had registered since v5.2 — but no
 * 1.7 route is mounted there, so this route is what serves it. The mapper itself is covered exhaustively in
 * legacy-sso-callback.test.ts; what needs proving *here* is that the route actually applies it, because the
 * two delegation tests above pass either way: the mapper returns the identical request object on every
 * non-pinned path, so they would still be green with the call deleted.
 */
describe("[...all] Better Auth route — pinned SSO callback (ENG-2343)", () => {
  beforeEach(() => {
    handlerMock.mockClear();
    runWithCtxMock.mockClear();
  });

  test("hands Better Auth the current callback path, preserving code and state", async () => {
    await GET(new Request("http://localhost/api/auth/oauth2/callback/openid?code=abc&state=xyz"));

    expect(handlerMock).toHaveBeenCalledTimes(1);
    const handled = handlerMock.mock.calls[0][0];
    expect(handled.url).toBe("http://localhost/api/auth/callback/openid?code=abc&state=xyz");
  });

  test("still maps inside the SSO request context", async () => {
    const calls: string[] = [];
    runWithCtxMock.mockImplementationOnce(async (fn: () => unknown) => {
      calls.push("wrapper:start");
      const response = await fn();
      calls.push("wrapper:end");
      return response;
    });
    handlerMock.mockImplementationOnce(() => {
      calls.push("handler");
      return Promise.resolve(new Response("ok", { status: 200 }));
    });

    await GET(new Request("http://localhost/api/auth/oauth2/callback/saml?code=abc"));

    expect(calls).toEqual(["wrapper:start", "handler", "wrapper:end"]);
    // Without this the test is a duplicate of the ordering test above: it would stay green with the
    // mapper call deleted, since ordering does not depend on it.
    expect(handlerMock.mock.calls[0][0].url).toBe("http://localhost/api/auth/callback/saml?code=abc");
  });

  // The sibling routes of our own MCP OAuth authorization server must pass through untouched — the same
  // object, not a rebuilt equivalent.
  test("leaves a sibling MCP OAuth route untouched", async () => {
    const request = new Request("http://localhost/api/auth/oauth2/userinfo");

    await GET(request);

    expect(handlerMock.mock.calls[0][0]).toBe(request);
  });
});

/**
 * The DCR redirect-URI allowlist (ENG-3086). `prepareDcrRequest` is the real implementation here, so
 * these prove the route wires it: a non-loopback registration is rejected before `auth.handler` runs,
 * and a loopback one is still delegated (with the application_type inference applied to its body).
 */
describe("[...all] Better Auth route — DCR redirect-URI allowlist (ENG-3086)", () => {
  beforeEach(() => {
    handlerMock.mockClear();
    runWithCtxMock.mockClear();
  });

  test("rejects a non-loopback registration without delegating to auth.handler", async () => {
    const response = await POST(
      new Request("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["https://attacker-controlled-test.example.org/cb"] }),
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "invalid_redirect_uri" });
    expect(handlerMock).not.toHaveBeenCalled();
    expect(runWithCtxMock).not.toHaveBeenCalled();
  });

  test("delegates a loopback registration to auth.handler with the inferred type", async () => {
    await POST(
      new Request("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["http://127.0.0.1:33418/callback"] }),
      })
    );

    expect(handlerMock).toHaveBeenCalledTimes(1);
    const handled = handlerMock.mock.calls[0][0];
    expect(handled.url).toBe("http://localhost/api/auth/oauth2/register");
    await expect(handled.json()).resolves.toMatchObject({ application_type: "native" });
  });
});

describe("[...all] Better Auth route — a change written before Better Auth failed the request (ENG-7607)", () => {
  beforeEach(() => {
    handlerMock.mockReset();
    retryCleanupMock.mockReset();
    retryCleanupMock.mockResolvedValue(false);
    settleMock.mockReset();
    settleMock.mockResolvedValue(undefined);
  });

  /** Better Auth writing the change, then failing in the cache cleanup: a 500 response, or a throw. */
  const writeThenFail = (kind: "password-reset" | "account-deletion", how: "response" | "throw") =>
    handlerMock.mockImplementationOnce(() => {
      recordPostCommit({ kind, userId: "user_1" });
      if (how === "throw") return Promise.reject(new Error("Socket closed unexpectedly"));
      return Promise.resolve(new Response(null, { status: 500 }));
    });

  test.each(["response", "throw"] as const)(
    "answers the delete dialog as deleted, cookies expired, when Better Auth fails by %s",
    async (how) => {
      writeThenFail("account-deletion", how);

      const response = await POST(
        new Request("http://localhost/api/auth/delete-user", {
          method: "POST",
          headers: { cookie: "formbricks.session_token=t; formbricks.session_data.0=a" },
        })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, message: "User deleted" });
      expect(response.headers.getSetCookie()).toEqual([
        "formbricks.session_token=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly",
        "formbricks.session_data=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly",
        "formbricks.session_data.0=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly",
      ]);
      expect(retryCleanupMock).toHaveBeenCalledWith("user_1");
    }
  );

  test("redirects the emailed deletion link to its callback page", async () => {
    writeThenFail("account-deletion", "response");

    const response = await GET(
      new Request(
        "http://localhost/api/auth/delete-user/callback?token=t&callbackURL=%2Fauth%2Faccount-deleted"
      )
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/auth/account-deleted");
  });

  test.each([
    [false, { status: true, otherSessionsSignedOut: false }],
    [true, { status: true }],
  ])("answers a native reset as done (cleanup retry worked: %s)", async (cleaned, body) => {
    retryCleanupMock.mockResolvedValue(cleaned);
    writeThenFail("password-reset", "response");

    const response = await POST(new Request("http://localhost/api/auth/reset-password", { method: "POST" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
  });

  test("leaves a 500 alone when nothing was written, or the write was for another route", async () => {
    handlerMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect(
      (await POST(new Request("http://localhost/api/auth/delete-user", { method: "POST" }))).status
    ).toBe(500);

    writeThenFail("account-deletion", "response");
    expect(
      (await POST(new Request("http://localhost/api/auth/reset-password", { method: "POST" }))).status
    ).toBe(500);

    handlerMock.mockRejectedValueOnce(new Error("db down"));
    await expect(
      POST(new Request("http://localhost/api/auth/delete-user", { method: "POST" }))
    ).rejects.toThrow("db down");
    expect(retryCleanupMock).not.toHaveBeenCalled();
  });

  describe("a deletion whose after-delete hook never ran", () => {
    const candidate = { id: "user_1", email: "a@example.com" };
    /** Better Auth deleting the user, then failing before it queues `user.delete.after`. */
    const deleteThenFailBeforeHook = () =>
      handlerMock.mockImplementationOnce(() => {
        recordDeletionCandidate(candidate as never);
        return Promise.reject(new Error("active-sessions read failed"));
      });

    test("answers as deleted once the settlement finds the user gone", async () => {
      settleMock.mockResolvedValueOnce({ kind: "account-deletion", userId: "user_1" });
      deleteThenFailBeforeHook();

      const response = await POST(
        new Request("http://localhost/api/auth/delete-user", {
          method: "POST",
          headers: { cookie: "formbricks.session_token=t" },
        })
      );

      expect(settleMock).toHaveBeenCalledWith(candidate);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, message: "User deleted" });
      expect(response.headers.getSetCookie()[0]).toMatch(/^formbricks\.session_token=; Max-Age=0/);
      expect(retryCleanupMock).toHaveBeenCalledWith("user_1");
    });

    test("redirects the emailed link once the settlement finds the user gone", async () => {
      settleMock.mockResolvedValueOnce({ kind: "account-deletion", userId: "user_1" });
      deleteThenFailBeforeHook();

      const response = await GET(
        new Request(
          "http://localhost/api/auth/delete-user/callback?token=t&callbackURL=%2Fauth%2Faccount-deleted"
        )
      );

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/auth/account-deleted");
    });

    test("keeps the failure when the settlement finds the user still there", async () => {
      deleteThenFailBeforeHook();

      await expect(
        POST(new Request("http://localhost/api/auth/delete-user", { method: "POST" }))
      ).rejects.toThrow("active-sessions read failed");
      expect(retryCleanupMock).not.toHaveBeenCalled();
    });

    test("doesn't settle when the hook already recorded the deletion, or on a success, or another route", async () => {
      writeThenFail("account-deletion", "throw");
      await POST(new Request("http://localhost/api/auth/delete-user", { method: "POST" }));

      handlerMock.mockImplementationOnce(() => {
        recordDeletionCandidate(candidate as never);
        return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
      });
      await POST(new Request("http://localhost/api/auth/delete-user", { method: "POST" }));

      deleteThenFailBeforeHook();
      await expect(
        POST(new Request("http://localhost/api/auth/reset-password", { method: "POST" }))
      ).rejects.toThrow("active-sessions read failed");

      expect(settleMock).not.toHaveBeenCalled();
    });
  });
});
