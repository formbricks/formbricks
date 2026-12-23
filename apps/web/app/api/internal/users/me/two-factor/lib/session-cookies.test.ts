import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { getActiveSessionByToken } from "@/modules/auth/lib/proxy-session";
import { getSessionTokenFromCookieHeader } from "@/modules/auth/lib/session-cookie";
import { readSessionTokenToKeep, withSetCookies } from "./session-cookies";

const requestHeaders = vi.hoisted(() => ({
  cookie: "better-auth.session_token=current.sig" as string | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("next/headers", () => ({
  headers: vi.fn(() =>
    Promise.resolve(new Headers(requestHeaders.cookie ? { cookie: requestHeaders.cookie } : {}))
  ),
}));
vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "better-auth.session_token" } } }),
  },
}));
vi.mock("@/modules/auth/lib/proxy-session", () => ({ getActiveSessionByToken: vi.fn() }));
vi.mock("@/modules/auth/lib/session-cookie", () => ({ getSessionTokenFromCookieHeader: vi.fn() }));

const setCookies = (...values: string[]) => {
  const result = new Headers();
  for (const value of values) result.append("Set-Cookie", value);
  return result;
};

describe("readSessionTokenToKeep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestHeaders.cookie = "better-auth.session_token=current.sig";
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue("current");
    vi.mocked(getActiveSessionByToken).mockResolvedValue({ userId: "user-1" } as never);
  });

  test("keeps the session Better Auth minted, the last one set, without looking at the request", async () => {
    const minted = setCookies(
      "better-auth.session_token=old.sig; Path=/",
      "other=1; Path=/",
      `better-auth.session_token=${encodeURIComponent("new-token.c2lnbmF0dXJl")}; Path=/; HttpOnly`
    );

    expect(await readSessionTokenToKeep("user-1", minted)).toBe("new-token");
    expect(getActiveSessionByToken).not.toHaveBeenCalled();
  });

  test("when Better Auth minted none, keeps this request's session if it is live and the user's", async () => {
    // A signed-looking cookie under another name is not a minted session.
    expect(await readSessionTokenToKeep("user-1", setCookies("other=unrelated.sig; Path=/"))).toBe("current");
    expect(getSessionTokenFromCookieHeader).toHaveBeenCalledWith("better-auth.session_token=current.sig");
    expect(getActiveSessionByToken).toHaveBeenCalledWith("current");
  });

  test("keeps nothing when the request's session belongs to someone else", async () => {
    vi.mocked(getActiveSessionByToken).mockResolvedValue({ userId: "user-2" } as never);

    expect(await readSessionTokenToKeep("user-1", setCookies())).toBeNull();
  });

  test("keeps nothing when the request's session is no longer live", async () => {
    vi.mocked(getActiveSessionByToken).mockResolvedValue(null);

    expect(await readSessionTokenToKeep("user-1", setCookies())).toBeNull();
  });

  test("keeps nothing when the request carries no valid session cookie", async () => {
    requestHeaders.cookie = null;
    vi.mocked(getSessionTokenFromCookieHeader).mockReturnValue(null);
    vi.mocked(getActiveSessionByToken).mockResolvedValue(null);

    expect(await readSessionTokenToKeep("user-1", setCookies())).toBeNull();
    expect(getSessionTokenFromCookieHeader).toHaveBeenCalledWith(null);
  });

  test("keeps nothing, and logs, when the session lookup fails", async () => {
    vi.mocked(getActiveSessionByToken).mockRejectedValue(new Error("db down"));

    expect(await readSessionTokenToKeep("user-1", setCookies())).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "Could not read the session to keep after a 2FA change"
    );
  });

  test("keeps nothing, and logs, when the minted cookie can't be decoded", async () => {
    expect(
      await readSessionTokenToKeep("user-1", setCookies("better-auth.session_token=%E0%A4%A.sig; Path=/"))
    ).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "Could not read the session to keep after a 2FA change"
    );
  });

  test("ignores a minted cookie without a signature", async () => {
    expect(await readSessionTokenToKeep("user-1", setCookies("better-auth.session_token=unsigned"))).toBe(
      "current"
    );
  });
});

describe("withSetCookies", () => {
  test("appends every cookie Better Auth set to the response, keeping the ones it had", () => {
    const own = new Response(null, { headers: { "Set-Cookie": "own=0; Path=/" } });
    const response = withSetCookies(own, setCookies("a=1; Path=/", "b=2; Path=/"));

    expect(response.headers.getSetCookie()).toEqual(["own=0; Path=/", "a=1; Path=/", "b=2; Path=/"]);
  });
});
