import { describe, expect, test } from "vitest";
import {
  deletedAccountResponse,
  expiredSessionCookies,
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
      expect(cookie).toMatch(/=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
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
      "better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      "better-auth.session_data=; Max-Age=0; Path=/app; Domain=example.test; HttpOnly; SameSite=None; Secure",
    ]);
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
    expect(response.headers.getSetCookie().length).toBeGreaterThanOrEqual(2);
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
    expect(await resetPasswordResponse(true).json()).toEqual({ status: true });
    expect(await resetPasswordResponse(false).json()).toEqual({
      status: true,
      otherSessionsSignedOut: false,
    });
  });
});
