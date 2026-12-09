// Next internals: the merge test below runs Next's own `appendMutableCookies`, so follow them on a Next upgrade.
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { appendMutableCookies } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import { describe, expect, test } from "vitest";
import {
  deletedAccountResponse,
  expiredSessionCookies,
  expiredSessionCookiesFor,
  isCommittedChangeOn,
  resetPasswordResponse,
} from "./committed-change-response";

const secure = { path: "/", secure: true, httpOnly: true, sameSite: "lax" };
const cookies = {
  sessionToken: { name: "__Secure-better-auth.session_token", attributes: secure },
  sessionData: { name: "__Secure-better-auth.session_data", attributes: secure },
  dontRememberToken: { name: "__Secure-better-auth.dont_remember", attributes: secure },
};
const names = {
  sessionToken: cookies.sessionToken.name,
  sessionData: cookies.sessionData.name,
  dontRememberToken: cookies.dontRememberToken.name,
};

const request = (url: string, cookie = "") => new Request(url, { headers: cookie ? { cookie } : {} });

describe("expiredSessionCookies", () => {
  test("expires the session cookies the request carried, the cache cookie's chunks included", () => {
    const expired = expiredSessionCookies(
      request(
        "https://app.test/api/auth/delete-user",
        `${names.sessionToken}=t; ${names.sessionData}.0=a; ${names.sessionData}.1 =b; ${names.dontRememberToken}=x; other=1`
      ),
      cookies
    );

    expect(expired.map((c) => c.split("=")[0]).sort()).toEqual(
      [
        names.sessionToken,
        names.sessionData,
        `${names.sessionData}.0`,
        `${names.sessionData}.1`,
        names.dontRememberToken,
      ].sort()
    );
    for (const cookie of expired)
      expect(cookie).toMatch(
        /=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=\/; HttpOnly; SameSite=Lax; Secure$/
      );
  });

  test("carries SameSite=Strict for `sameSite: true`, and Partitioned with the Secure it requires", () => {
    const strict = { httpOnly: true, sameSite: true, secure: false, partitioned: true };
    const expired = expiredSessionCookies(request("https://app.test/api/auth/delete-user"), {
      sessionToken: { name: "t", attributes: strict },
      sessionData: { name: "d", attributes: strict },
      dontRememberToken: { name: "r", attributes: strict },
    });

    expect(expired[0]).toBe(
      "t=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Strict; Secure; Partitioned"
    );
  });

  test.each([
    ["a __Secure- name", "__Secure-t", { sameSite: "lax" }],
    ["a __Host- name", "__Host-t", { sameSite: "lax" }],
    ["SameSite=None", "t", { sameSite: "None" }],
  ])("adds the Secure the cookie library forces for %s, even when `secure` is false", (_, name, extra) => {
    const attributes = { httpOnly: true, secure: false, ...extra };
    const [expired] = expiredSessionCookies(request("https://app.test/api/auth/delete-user"), {
      sessionToken: { name, attributes },
      sessionData: { name: "d", attributes },
      dontRememberToken: { name: "r", attributes },
    });

    expect(expired).toMatch(/; Secure$/);
  });

  test("leaves Secure off a plain cookie set without it", () => {
    const attributes = { httpOnly: true, secure: false, sameSite: "lax" };
    const [expired] = expiredSessionCookies(request("http://localhost/api/auth/delete-user"), {
      sessionToken: { name: "t", attributes },
      sessionData: { name: "d", attributes },
      dontRememberToken: { name: "r", attributes },
    });

    expect(expired).not.toContain("Secure");
  });

  test("always expires the token and the cache cookie, with the attributes Better Auth set them with", () => {
    const plain = { httpOnly: true, sameSite: "lax", secure: false };
    const scoped = { path: "/app", domain: "example.test", httpOnly: true, sameSite: "none", secure: true };
    const expired = expiredSessionCookies(request("http://localhost/api/auth/delete-user"), {
      sessionToken: { name: "better-auth.session_token", attributes: plain },
      sessionData: { name: "better-auth.session_data", attributes: scoped },
      dontRememberToken: { name: "x", attributes: plain },
    });

    expect(expired).toEqual([
      "better-auth.session_token=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Lax",
      "better-auth.session_data=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/app; Domain=example.test; HttpOnly; SameSite=None; Secure",
    ]);
  });
});

describe("expiredSessionCookiesFor", () => {
  // A route that also set cookies through Next's `cookies()` (Better Auth's `nextCookies`) has its response's
  // cookies re-serialized by Next, which drops a zero `Max-Age`: the expiry must still reach the browser.
  test("still expires the session after Next merges a session cookie set through cookies()", () => {
    const mirrored = new ResponseCookies(new Headers());
    mirrored.set({ name: names.sessionToken, value: "new.sig", ...secure, sameSite: "lax" });
    const headers = new Headers();
    for (const cookie of expiredSessionCookiesFor(null, cookies)) headers.append("Set-Cookie", cookie);

    appendMutableCookies(headers, { [Symbol.for("next.mutated.cookies")]: mirrored.getAll() } as never);

    const token = headers.getSetCookie().find((cookie) => cookie.startsWith(`${names.sessionToken}=`));
    expect(token).toMatch(/^__Secure-better-auth\.session_token=; .*Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  });
});

describe("deletedAccountResponse", () => {
  test("answers the delete dialog with Better Auth's success body and expired cookies", async () => {
    const response = deletedAccountResponse(
      request("https://app.test/api/auth/delete-user"),
      "/delete-user",
      cookies
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, message: "User deleted" });
    expect(response.headers.getSetCookie().length).toBeGreaterThanOrEqual(2);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test.each([
    ["the link's same-site callbackURL", "/auth/account-deleted?x=1", "/auth/account-deleted?x=1"],
    ["the account-deleted page for an off-site callbackURL", "https://evil.test/", "/auth/account-deleted"],
    ["the account-deleted page for a protocol-relative one", "//evil.test/", "/auth/account-deleted"],
    ["the account-deleted page for a backslash one", "/\\evil.test/", "/auth/account-deleted"],
    ["the account-deleted page for a tab-smuggled one", "/\t/evil.test", "/auth/account-deleted"],
    ["the account-deleted page for a newline-smuggled one", "/\n/evil.test", "/auth/account-deleted"],
    ["the account-deleted page for a javascript: one", "javascript:alert(1)", "/auth/account-deleted"],
    ["the account-deleted page for a dot-segment one", "/.//evil.test/", "/auth/account-deleted"],
    ["the account-deleted page for a parent-segment one", "/a/..//evil.test", "/auth/account-deleted"],
    ["the account-deleted page for an encoded-dot one", "/%2e//evil.test", "/auth/account-deleted"],
    ["the account-deleted page for a leading-parent one", "/..//evil.test", "/auth/account-deleted"],
  ])("redirects the emailed link to %s", (_, callbackURL, location) => {
    const url = `https://app.test/api/auth/delete-user/callback?token=t&callbackURL=${encodeURIComponent(callbackURL)}`;
    const response = deletedAccountResponse(request(url), "/delete-user/callback", cookies);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(location);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie().length).toBeGreaterThanOrEqual(2);
  });
});

describe("deletedAccountResponse behind a proxy", () => {
  // The standalone image sees its own origin (`0.0.0.0:3000`), not the host the browser used.
  const internal = (callbackURL: string) =>
    request(
      `http://0.0.0.0:3000/api/auth/delete-user/callback?token=t&callbackURL=${encodeURIComponent(callbackURL)}`
    );

  test.each(["//0.0.0.0:3000/x", "http://0.0.0.0:3000/x", "///0.0.0.0:3000/x", "//user@0.0.0.0:3000/x"])(
    "never sends the browser to the server's internal origin for %j",
    (callbackURL) => {
      const response = deletedAccountResponse(internal(callbackURL), "/delete-user/callback", cookies);

      expect(response.headers.get("location")).toBe("/auth/account-deleted");
    }
  );

  test("sends a non-ASCII path percent-encoded, so the header can carry it", () => {
    const response = deletedAccountResponse(internal("/日本?q=€"), "/delete-user/callback", cookies);

    expect(response.headers.get("location")).toBe("/%E6%97%A5%E6%9C%AC?q=%E2%82%AC");
  });
});

describe("isCommittedChangeOn", () => {
  test.each([
    [{ kind: "account-deletion", userId: "u" }, "/delete-user", true],
    [{ kind: "account-deletion", userId: "u" }, "/delete-user/callback", true],
    [{ kind: "password-reset", userId: "u" }, "/reset-password", true],
    [{ kind: "password-reset", userId: "u" }, "/delete-user", false],
    [{ kind: "account-deletion", userId: "u" }, "/sign-in/email", false],
    [undefined, "/delete-user", false],
  ] as const)("%j on %s is %s", (committed, path, expected) => {
    expect(isCommittedChangeOn(committed, path)).toBe(expected);
  });
});

describe("resetPasswordResponse", () => {
  test("is Better Auth's success body, saying when other devices aren't all signed out", async () => {
    expect(resetPasswordResponse(false).headers.get("cache-control")).toBe("no-store");
    expect(await resetPasswordResponse(true).json()).toEqual({ status: true });
    expect(await resetPasswordResponse(false).json()).toEqual({
      status: true,
      otherSessionsSignedOut: false,
    });
  });
});
