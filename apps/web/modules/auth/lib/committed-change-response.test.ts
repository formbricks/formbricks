import { describe, expect, test } from "vitest";
import {
  deletedAccountResponse,
  expiredSessionCookies,
  isCommittedChangeOn,
  resetPasswordResponse,
} from "./committed-change-response";

const names = {
  sessionToken: "__Secure-better-auth.session_token",
  sessionData: "__Secure-better-auth.session_data",
  dontRememberToken: "__Secure-better-auth.dont_remember",
};

const request = (url: string, cookie = "") => new Request(url, { headers: cookie ? { cookie } : {} });

describe("expiredSessionCookies", () => {
  test("expires the session cookies the request carried, the cache cookie's chunks included", () => {
    const cookies = expiredSessionCookies(
      request(
        "https://app.test/api/auth/delete-user",
        `${names.sessionToken}=t; ${names.sessionData}.0=a; ${names.sessionData}.1 =b; ${names.dontRememberToken}=x; other=1`
      ),
      names
    );

    expect(cookies.map((c) => c.split("=")[0]).sort()).toEqual(
      [
        names.sessionToken,
        names.sessionData,
        `${names.sessionData}.0`,
        `${names.sessionData}.1`,
        names.dontRememberToken,
      ].sort()
    );
    for (const cookie of cookies)
      expect(cookie).toMatch(/=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  });

  test("always expires the token and the cache cookie, and leaves Secure off a plain-http name", () => {
    const plain = {
      sessionToken: "better-auth.session_token",
      sessionData: "better-auth.session_data",
      dontRememberToken: "x",
    };
    const cookies = expiredSessionCookies(request("http://localhost/api/auth/delete-user"), plain);

    expect(cookies).toEqual([
      "better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
      "better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
    ]);
  });
});

describe("deletedAccountResponse", () => {
  test("answers the delete dialog with Better Auth's success body and expired cookies", async () => {
    const response = deletedAccountResponse(
      request("https://app.test/api/auth/delete-user"),
      "/delete-user",
      names
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, message: "User deleted" });
    expect(response.headers.getSetCookie().length).toBeGreaterThanOrEqual(2);
  });

  test.each([
    [
      "the link's same-site callbackURL",
      "/auth/account-deleted?x=1",
      "https://app.test/auth/account-deleted?x=1",
    ],
    [
      "the account-deleted page for an off-site callbackURL",
      "https://evil.test/",
      "https://app.test/auth/account-deleted",
    ],
    [
      "the account-deleted page for a protocol-relative one",
      "//evil.test/",
      "https://app.test/auth/account-deleted",
    ],
    [
      "the account-deleted page for a backslash one",
      "/\\evil.test/",
      "https://app.test/auth/account-deleted",
    ],
  ])("redirects the emailed link to %s", (_, callbackURL, location) => {
    const url = `https://app.test/api/auth/delete-user/callback?token=t&callbackURL=${encodeURIComponent(callbackURL)}`;
    const response = deletedAccountResponse(request(url), "/delete-user/callback", names);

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
