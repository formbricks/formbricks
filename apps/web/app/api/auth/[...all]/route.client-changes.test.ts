import { handlerMock, retryCleanupMock, settleMock } from "./__mocks__/route-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { recordDeletionCandidate, recordPostCommit } from "@/modules/auth/lib/post-commit-outcome";
import { GET, POST } from "./route";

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
