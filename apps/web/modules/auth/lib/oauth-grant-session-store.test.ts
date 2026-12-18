import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { oauthGrantReadsSessionStoreBeforeHandler } from "./oauth-grant-session-store";
import { getActiveSessionByToken } from "./proxy-session";

vi.mock("./proxy-session", () => ({ getActiveSessionByToken: vi.fn() }));

/** Better Auth's own signed-cookie read, as the hook sees it: the token it will use, or null/false. */
const signedToken = vi.fn<() => Promise<string | null | false>>();

const CACHE_COOKIE = "better-auth.session_data";
const TOKEN_NAME = "better-auth.session_token";
const TOKEN_COOKIE = `${TOKEN_NAME}=abc.sig`;

const authCookies = (cacheCookieName = CACHE_COOKIE, tokenName = TOKEN_NAME) => ({
  sessionData: { name: cacheCookieName },
  sessionToken: { name: tokenName },
});

const contextFor = (
  path: string,
  cookie: string | null,
  cacheCookieName = CACHE_COOKIE,
  tokenName = TOKEN_NAME
) => {
  const headers = new Headers(cookie === null ? {} : { cookie });
  const ctx = {
    path,
    headers,
    getSignedCookie: signedToken,
    context: { authCookies: authCookies(cacheCookieName, tokenName), secret: "s" },
  } as unknown as AuthHookContext;
  return { ctx, headers };
};

const requestOnly = (cookie: string) =>
  ({
    path: "/oauth2/authorize",
    headers: undefined,
    request: new Request("http://localhost:3000/api/auth/oauth2/authorize", { headers: { cookie } }),
    getSignedCookie: signedToken,
    context: { authCookies: authCookies(), secret: "s" },
  }) as unknown as AuthHookContext;

describe("oauthGrantReadsSessionStoreBeforeHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A signed session cookie whose Postgres row is live: the ordinary signed-in browser.
    signedToken.mockResolvedValue("abc");
    vi.mocked(getActiveSessionByToken).mockResolvedValue({
      userId: "user_1",
      expires: new Date(Date.now() + 60_000),
      user: { isActive: true },
    });
  });

  test.each(["/oauth2/authorize", "/oauth2/consent", "/oauth2/continue", "/oauth2/update-consent"])(
    "drops the session cache cookie on %s and keeps a live session's token",
    async (path) => {
      const { ctx, headers } = contextFor(path, `${TOKEN_COOKIE}; ${CACHE_COOKIE}=eyJ.payload; theme=dark`);

      await oauthGrantReadsSessionStoreBeforeHandler(ctx);

      expect(headers.get("cookie")).toBe(`${TOKEN_COOKIE}; theme=dark`);
      expect(signedToken).toHaveBeenCalledWith(TOKEN_NAME, "s");
      expect(getActiveSessionByToken).toHaveBeenCalledWith("abc");
    }
  );

  test.each(["/oauth2/authorize", "/oauth2/consent", "/oauth2/continue", "/oauth2/update-consent"])(
    "drops the session token too on %s when its Postgres row is gone (ENG-7687)",
    async (path) => {
      vi.mocked(getActiveSessionByToken).mockResolvedValue(null);
      const { ctx, headers } = contextFor(path, `${TOKEN_COOKIE}; ${CACHE_COOKIE}=eyJ.payload; theme=dark`);

      await oauthGrantReadsSessionStoreBeforeHandler(ctx);

      expect(headers.get("cookie")).toBe("theme=dark");
    }
  );

  test("drops a session token written with whitespace before the = when its row is gone", async () => {
    vi.mocked(getActiveSessionByToken).mockResolvedValue(null);
    const { ctx, headers } = contextFor("/oauth2/consent", `${TOKEN_NAME} =abc.sig; theme=dark`);

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe("theme=dark");
  });

  test.each([null, false] as const)(
    "checks no row when Better Auth reads no valid token (%s)",
    async (read) => {
      signedToken.mockResolvedValue(read);
      const { ctx, headers } = contextFor("/oauth2/authorize", "theme=dark");

      await oauthGrantReadsSessionStoreBeforeHandler(ctx);

      expect(getActiveSessionByToken).not.toHaveBeenCalled();
      expect(headers.get("cookie")).toBe("theme=dark");
    }
  );

  test("drops every chunk of a split cache cookie, and nothing that only shares its prefix", async () => {
    const { ctx, headers } = contextFor(
      "/oauth2/authorize",
      `${TOKEN_COOKIE}; ${CACHE_COOKIE}.0=aaa; ${CACHE_COOKIE}.1=bbb; ${CACHE_COOKIE}_other=keep; ${CACHE_COOKIE}.x=keep`
    );

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe(`${TOKEN_COOKIE}; ${CACHE_COOKIE}_other=keep; ${CACHE_COOKIE}.x=keep`);
  });

  test("uses the configured cookie names, which carry the __Secure- prefix over https", async () => {
    const name = "__Secure-better-auth.session_data";
    const { ctx, headers } = contextFor(
      "/oauth2/consent",
      `__Secure-better-auth.session_token=abc; ${name}=eyJ; ${CACHE_COOKIE}=plain`,
      name,
      "__Secure-better-auth.session_token"
    );

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe(`__Secure-better-auth.session_token=abc; ${CACHE_COOKIE}=plain`);
  });

  test.each([
    "/get-session",
    "/oauth2/token",
    "/oauth2/get-consents",
    "/sign-in/email",
    "/oauth2/authorize/x",
  ])("leaves %s alone, cookie cache and all", async (path) => {
    const cookie = `${TOKEN_COOKIE}; ${CACHE_COOKIE}=eyJ.payload`;
    const { ctx, headers } = contextFor(path, cookie);

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe(cookie);
    expect(getActiveSessionByToken).not.toHaveBeenCalled();
  });

  test("does nothing without a cookie header, and keeps a live session without a cache cookie", async () => {
    const withoutHeader = contextFor("/oauth2/authorize", null);
    await oauthGrantReadsSessionStoreBeforeHandler(withoutHeader.ctx);
    expect(withoutHeader.headers.has("cookie")).toBe(false);

    const withoutCache = contextFor("/oauth2/authorize", TOKEN_COOKIE);
    await oauthGrantReadsSessionStoreBeforeHandler(withoutCache.ctx);
    expect(withoutCache.headers.get("cookie")).toBe(TOKEN_COOKIE);
  });

  test.each([
    ["a space before the =", `${CACHE_COOKIE} =jwt`],
    ["a tab before the =", `${CACHE_COOKIE}\t=jwt`],
    ["a non-breaking space before the =", `${CACHE_COOKIE}\u00a0=jwt`],
    ["a chunk with a space before the =", `${CACHE_COOKIE}.0 =jwt`],
    ["no space after the ;", `theme=dark;${CACHE_COOKIE}=jwt`],
  ])("drops the cache cookie with %s, as the readers would parse it", async (_label, cacheCookie) => {
    const { ctx, headers } = contextFor("/oauth2/consent", `${TOKEN_COOKIE}; ${cacheCookie}`);

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).not.toContain("jwt");
    expect(headers.get("cookie")).toContain("session_token=abc.sig");
  });

  test("refuses a request that carries the cache cookie only on `request`, where it cannot be edited", async () => {
    await expect(
      oauthGrantReadsSessionStoreBeforeHandler(requestOnly(`${TOKEN_COOKIE}; ${CACHE_COOKIE}=jwt`))
    ).rejects.toThrow(/not accepted/);
  });

  test("refuses a request-only call whose session has no live row", async () => {
    vi.mocked(getActiveSessionByToken).mockResolvedValue(null);

    await expect(oauthGrantReadsSessionStoreBeforeHandler(requestOnly(TOKEN_COOKIE))).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test("refuses a session already resolved on the context when its row is gone", async () => {
    vi.mocked(getActiveSessionByToken).mockImplementation((token) =>
      Promise.resolve(
        token === "context-token"
          ? null
          : { userId: "u", expires: new Date(Date.now() + 60_000), user: { isActive: true } }
      )
    );
    const { ctx } = contextFor("/oauth2/authorize", TOKEN_COOKIE);
    (ctx.context as { session?: unknown }).session = { session: { token: "context-token" } };

    await expect(oauthGrantReadsSessionStoreBeforeHandler(ctx)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("refuses a session already resolved on the context without a token to check", async () => {
    const { ctx } = contextFor("/oauth2/authorize", TOKEN_COOKIE);
    (ctx.context as { session?: unknown }).session = { session: {} };

    await expect(oauthGrantReadsSessionStoreBeforeHandler(ctx)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("keeps a session already resolved on the context when its row is live", async () => {
    const { ctx, headers } = contextFor("/oauth2/authorize", TOKEN_COOKIE);
    (ctx.context as { session?: unknown }).session = { session: { token: "abc" } };

    await expect(oauthGrantReadsSessionStoreBeforeHandler(ctx)).resolves.toBeUndefined();
    expect(headers.get("cookie")).toBe(TOKEN_COOKIE);
  });

  test("refuses when the context session's row goes between its check and the cookie's", async () => {
    vi.mocked(getActiveSessionByToken)
      .mockResolvedValueOnce({
        userId: "u",
        expires: new Date(Date.now() + 60_000),
        user: { isActive: true },
      })
      .mockResolvedValueOnce(null);
    const { ctx } = contextFor("/oauth2/authorize", TOKEN_COOKIE);
    (ctx.context as { session?: unknown }).session = { session: { token: "abc" } };

    await expect(oauthGrantReadsSessionStoreBeforeHandler(ctx)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("keeps a live context session when only an older token cookie has no row", async () => {
    vi.mocked(getActiveSessionByToken).mockImplementation((token) =>
      Promise.resolve(
        token === "fresh"
          ? { userId: "u", expires: new Date(Date.now() + 60_000), user: { isActive: true } }
          : null
      )
    );
    const { ctx, headers } = contextFor("/oauth2/authorize", `${TOKEN_COOKIE}; theme=dark`);
    (ctx.context as { session?: unknown }).session = { session: { token: "fresh" } };

    await expect(oauthGrantReadsSessionStoreBeforeHandler(ctx)).resolves.toBeUndefined();
    expect(headers.get("cookie")).toBe("theme=dark");
  });

  test("drops every token segment Better Auth could read when the token it reads has no row", async () => {
    vi.mocked(getActiveSessionByToken).mockResolvedValue(null);
    const { ctx, headers } = contextFor(
      "/oauth2/authorize",
      `${TOKEN_NAME} =revoked.sig; ${TOKEN_NAME}=own.sig; theme=dark`
    );

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe("theme=dark");
  });

  test("lets a request-only call with a live session and no cache cookie through", async () => {
    await expect(
      oauthGrantReadsSessionStoreBeforeHandler(requestOnly(TOKEN_COOKIE))
    ).resolves.toBeUndefined();
  });
});
