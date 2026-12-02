import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthHookContext } from "@/modules/ee/sso/lib/better-auth-hooks";
import { oauthGrantReadsSessionStoreBeforeHandler } from "./oauth-grant-session-store";
import { getProxySessionFromCookieHeader } from "./proxy-session";
import { getSessionTokenFromCookieHeader } from "./session-cookie";

vi.mock("./proxy-session", () => ({ getProxySessionFromCookieHeader: vi.fn() }));
vi.mock("./session-cookie", () => ({ getSessionTokenFromCookieHeader: vi.fn() }));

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
    context: { authCookies: authCookies(cacheCookieName, tokenName) },
  } as unknown as AuthHookContext;
  return { ctx, headers };
};

const requestOnly = (cookie: string) =>
  ({
    path: "/oauth2/authorize",
    headers: undefined,
    request: new Request("http://localhost:3000/api/auth/oauth2/authorize", { headers: { cookie } }),
    context: { authCookies: authCookies() },
  }) as unknown as AuthHookContext;

describe("oauthGrantReadsSessionStoreBeforeHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A signed session cookie whose Postgres row is live: the ordinary signed-in browser.
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue("abc");
    vi.mocked(getProxySessionFromCookieHeader).mockResolvedValue({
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
    }
  );

  test.each(["/oauth2/authorize", "/oauth2/consent", "/oauth2/continue", "/oauth2/update-consent"])(
    "drops the session token too on %s when its Postgres row is gone (ENG-7687)",
    async (path) => {
      vi.mocked(getProxySessionFromCookieHeader).mockResolvedValue(null);
      const { ctx, headers } = contextFor(path, `${TOKEN_COOKIE}; ${CACHE_COOKIE}=eyJ.payload; theme=dark`);

      await oauthGrantReadsSessionStoreBeforeHandler(ctx);

      expect(headers.get("cookie")).toBe("theme=dark");
    }
  );

  test("drops a session token written with whitespace before the = when its row is gone", async () => {
    vi.mocked(getProxySessionFromCookieHeader).mockResolvedValue(null);
    const { ctx, headers } = contextFor("/oauth2/consent", `${TOKEN_NAME} =abc.sig; theme=dark`);

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(headers.get("cookie")).toBe("theme=dark");
  });

  test("checks no row for a browser with no signed session cookie", async () => {
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue(null);
    const { ctx, headers } = contextFor("/oauth2/authorize", "theme=dark");

    await oauthGrantReadsSessionStoreBeforeHandler(ctx);

    expect(getProxySessionFromCookieHeader).not.toHaveBeenCalled();
    expect(headers.get("cookie")).toBe("theme=dark");
  });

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
    expect(getProxySessionFromCookieHeader).not.toHaveBeenCalled();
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
    ["a non-breaking space before the =", `${CACHE_COOKIE} =jwt`],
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
    vi.mocked(getProxySessionFromCookieHeader).mockResolvedValue(null);

    await expect(oauthGrantReadsSessionStoreBeforeHandler(requestOnly(TOKEN_COOKIE))).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test("lets a request-only call with a live session and no cache cookie through", async () => {
    await expect(
      oauthGrantReadsSessionStoreBeforeHandler(requestOnly(TOKEN_COOKIE))
    ).resolves.toBeUndefined();
  });
});
