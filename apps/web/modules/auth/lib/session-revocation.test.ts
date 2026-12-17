import { beforeEach, describe, expect, test, vi } from "vitest";
import { ValidationError } from "@formbricks/types/errors";
import { getSessionTokensByIds, getSessionsByUserId } from "@/modules/auth/lib/auth-session-repository";
import {
  hashSessionToken,
  retrySessionCacheCleanup,
  revokeRecordedUserSessions,
  revokeSessionByToken,
  revokeUserSessionsExcept,
} from "@/modules/auth/lib/session-revocation";

const mocks = vi.hoisted(() => ({
  deleteSessions: vi.fn(),
  deleteUserSessions: vi.fn(),
}));

vi.mock("@/modules/auth/lib/auth-session-repository", () => ({
  getSessionTokensByIds: vi.fn(),
  getSessionsByUserId: vi.fn(),
}));

vi.mock("@/modules/auth/lib/auth", () => ({
  auth: {
    $context: Promise.resolve({
      internalAdapter: { deleteSessions: mocks.deleteSessions, deleteUserSessions: mocks.deleteUserSessions },
    }),
  },
}));

// The shared setup stubs `createHash`; the kept session is told apart by its real SHA-256 here.
vi.mock("crypto", async () => await vi.importActual<typeof import("crypto")>("crypto"));

vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

describe("revokeUserSessionsExcept", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteSessions.mockResolvedValue(undefined);
  });

  /**
   * The whole point of this helper: sessions live in Postgres AND Redis, and `findSession` reads Redis
   * first. Going through Better Auth's `deleteSessions` is what clears both — a bare Prisma delete would
   * leave every revoked session still resolvable by `auth.api.getSession`.
   */
  test("revokes through Better Auth's adapter, so both session stores are cleared", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "id-token-a", token: "token-a" },
      { id: "id-token-b", token: "token-b" },
    ]);

    const revoked = await revokeUserSessionsExcept({ userId: "user_1" });

    expect(mocks.deleteSessions).toHaveBeenCalledWith(["token-a", "token-b"]);
    expect(revoked).toBe(2);
  });

  test("spares the caller's own session", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "id-token-a", token: "token-a" },
      { id: "id-keep-me", token: "keep-me" },
      { id: "id-token-b", token: "token-b" },
    ]);

    const revoked = await revokeUserSessionsExcept({ userId: "user_1", keepSessionToken: "keep-me" });

    expect(mocks.deleteSessions).toHaveBeenCalledWith(["token-a", "token-b"]);
    expect(revoked).toBe(2);
  });

  test("does not touch the adapter when the only session is the one being kept", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([{ id: "id-keep-me", token: "keep-me" }]);

    const revoked = await revokeUserSessionsExcept({ userId: "user_1", keepSessionToken: "keep-me" });

    expect(mocks.deleteSessions).not.toHaveBeenCalled();
    expect(revoked).toBe(0);
  });

  /**
   * Fail-safe direction: `keepSessionToken` is only ever SUBTRACTED from the user's own token set, so an
   * absent or foreign value can only over-revoke the caller's sessions — never under-revoke, and never
   * reach another user. These two pin that, because the opposite would be a real hole.
   */
  test("sweeps the caller too when no token is supplied", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "id-token-a", token: "token-a" },
      { id: "id-token-b", token: "token-b" },
    ]);

    const revoked = await revokeUserSessionsExcept({ userId: "user_1", keepSessionToken: undefined });

    expect(mocks.deleteSessions).toHaveBeenCalledWith(["token-a", "token-b"]);
    expect(revoked).toBe(2);
  });

  test("a token belonging to someone else spares nothing and reaches nothing", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "id-token-a", token: "token-a" },
      { id: "id-token-b", token: "token-b" },
    ]);

    const revoked = await revokeUserSessionsExcept({
      userId: "user_1",
      keepSessionToken: "some-other-users-token",
    });

    // Everything of user_1's goes; the foreign token is never passed to the adapter.
    expect(mocks.deleteSessions).toHaveBeenCalledWith(["token-a", "token-b"]);
    expect(revoked).toBe(2);
  });

  test("is a no-op for a user with no sessions", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([]);

    expect(await revokeUserSessionsExcept({ userId: "user_1" })).toBe(0);
    expect(mocks.deleteSessions).not.toHaveBeenCalled();
  });

  test("enumerates from Postgres, which is the store that always has every session", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([{ id: "id-token-a", token: "token-a" }]);

    await revokeUserSessionsExcept({ userId: "user_1" });

    // Not `internalAdapter.listSessions`: under `secondaryStorage` that reads only the
    // `active-sessions-<userId>` Redis index and returns [] if it was evicted, revoking nothing.
    expect(getSessionsByUserId).toHaveBeenCalledWith("user_1");
  });

  // A two-factor change queues its retry for exactly this set, by id, so no token is queued.
  test("names the sessions it read by id when the revocation fails", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "id-a", token: "token-a" },
      { id: "id-keep", token: "keep-me" },
    ]);
    const storeError = new Error("redis down");
    mocks.deleteSessions.mockRejectedValue(storeError);

    const onUnrevoked = vi.fn();

    const error = await revokeUserSessionsExcept({
      userId: "user_1",
      keepSessionToken: "keep-me",
      onUnrevoked,
    }).catch((thrown: unknown) => thrown);

    // The store's own error, so callers log what failed; the ids go to this call's caller, never on the error.
    expect(error).toBe(storeError);
    expect(onUnrevoked).toHaveBeenCalledExactlyOnceWith(["id-a"]);
    expect(Object.keys(storeError)).toEqual([]);
  });

  // A failed connect rejects every pending store call with one error object: each caller still gets its own set.
  test("hands each concurrent caller its own sessions when they fail on one shared error", async () => {
    // Both store calls stay pending until the one connect fails. user_b reads its sessions only once
    // user_a's call is pending: a second in-flight `import()` of a mocked module can hang in vitest,
    // timing the test out (the helper imports `auth` dynamically).
    const sharedError = new Error("connect failed");
    let failConnect = () => {};
    const connect = new Promise<never>((_resolve, reject) => {
      failConnect = () => reject(sharedError);
    });
    connect.catch(() => {});
    const pendingStoreCalls: string[][] = [];
    let userAPending = () => {};
    const userAIsPending = new Promise<void>((resolve) => {
      userAPending = resolve;
    });
    mocks.deleteSessions.mockImplementation(async (tokens: string[]) => {
      pendingStoreCalls.push(tokens);
      userAPending();
      return await connect;
    });
    vi.mocked(getSessionsByUserId).mockImplementation(async (userId) => {
      if (userId === "user_b") await userAIsPending;
      return [{ id: `${userId}-session`, token: `${userId}-token` }];
    });
    const forA = vi.fn();
    const forB = vi.fn();

    const settled = Promise.allSettled([
      revokeUserSessionsExcept({ userId: "user_a", onUnrevoked: forA }),
      revokeUserSessionsExcept({ userId: "user_b", onUnrevoked: forB }),
    ]);
    await vi.waitFor(() => expect(pendingStoreCalls).toHaveLength(2));
    failConnect();
    const results = await settled;

    expect(results.map((result): unknown => result.status === "rejected" && result.reason)).toEqual([
      sharedError,
      sharedError,
    ]);

    expect(forA).toHaveBeenCalledExactlyOnceWith(["user_a-session"]);
    expect(forB).toHaveBeenCalledExactlyOnceWith(["user_b-session"]);
  });

  test("hands over no sessions when reading them failed", async () => {
    vi.mocked(getSessionsByUserId).mockRejectedValue(new Error("postgres down"));
    const onUnrevoked = vi.fn();

    await expect(revokeUserSessionsExcept({ userId: "user_1", onUnrevoked })).rejects.toThrow(
      "postgres down"
    );

    expect(onUnrevoked).not.toHaveBeenCalled();
  });
});

describe("revokeSessionByToken", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteSessions.mockResolvedValue(undefined);
  });

  test("revokes the one session through the adapter, so both stores are cleared", async () => {
    await revokeSessionByToken("token-a");

    expect(mocks.deleteSessions).toHaveBeenCalledWith(["token-a"]);
  });

  // The guard the retired `deleteSessionBySessionToken` carried. An empty token would otherwise reach
  // `secondaryStorage.delete("")` and a `deleteMany` on `token IN ('')` — a no-op that looks like a
  // successful revocation, which is the worst possible failure mode for this function.
  test.each([[""], ["   "]])("refuses a blank token (%j) instead of no-oping", async (token) => {
    await expect(revokeSessionByToken(token)).rejects.toThrow(ValidationError);

    expect(mocks.deleteSessions).not.toHaveBeenCalled();
  });
});

describe("revokeRecordedUserSessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteSessions.mockResolvedValue(undefined);
  });

  // The retry's whole contract: exactly the recorded set, read by id, with no time comparison.
  test("revokes exactly the sessions the change recorded", async () => {
    vi.mocked(getSessionTokensByIds).mockResolvedValue(["old-a", "old-b"]);

    await expect(
      revokeRecordedUserSessions({
        userId: "user_1",
        sessionIds: ["session_a", "session_b"],
        keepSessionTokenHash: null,
      })
    ).resolves.toBe(2);

    expect(getSessionTokensByIds).toHaveBeenCalledWith("user_1", ["session_a", "session_b"]);
    expect(getSessionsByUserId).not.toHaveBeenCalled();
    expect(mocks.deleteSessions).toHaveBeenCalledWith(["old-a", "old-b"]);
  });

  test("never revokes the kept session, even if it is in the set", async () => {
    vi.mocked(getSessionTokensByIds).mockResolvedValue(["old-a", "kept", "old-b"]);

    await expect(
      revokeRecordedUserSessions({
        userId: "user_1",
        sessionIds: ["session_a", "session_kept", "session_b"],
        keepSessionTokenHash: hashSessionToken("kept"),
      })
    ).resolves.toBe(2);

    expect(mocks.deleteSessions).toHaveBeenCalledWith(["old-a", "old-b"]);
  });

  test("with no recorded set, revokes every session but the kept one", async () => {
    vi.mocked(getSessionsByUserId).mockResolvedValue([
      { id: "session_a", token: "old-a" },
      { id: "session_kept", token: "kept" },
      { id: "session_b", token: "new-b" },
    ]);

    await expect(
      revokeRecordedUserSessions({
        userId: "user_1",
        sessionIds: null,
        keepSessionTokenHash: hashSessionToken("kept"),
      })
    ).resolves.toBe(2);

    expect(getSessionTokensByIds).not.toHaveBeenCalled();
    expect(mocks.deleteSessions).toHaveBeenCalledWith(["old-a", "new-b"]);
  });

  test("does nothing on a second run once the sessions are gone", async () => {
    vi.mocked(getSessionTokensByIds).mockResolvedValue([]);

    await expect(
      revokeRecordedUserSessions({ userId: "user_1", sessionIds: ["session_a"], keepSessionTokenHash: null })
    ).resolves.toBe(0);

    expect(mocks.deleteSessions).not.toHaveBeenCalled();
  });

  test("lets a session-store failure propagate, so the job retries", async () => {
    vi.mocked(getSessionTokensByIds).mockResolvedValue(["old-a"]);
    mocks.deleteSessions.mockRejectedValue(new Error("redis down"));

    await expect(
      revokeRecordedUserSessions({ userId: "user_1", sessionIds: ["session_a"], keepSessionTokenHash: null })
    ).rejects.toThrow("redis down");
  });
});

describe("hashSessionToken", () => {
  test("is the hex SHA-256 of the token", () => {
    expect(hashSessionToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("retrySessionCacheCleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("reruns Better Auth's cleanup for the user and reports success", async () => {
    mocks.deleteUserSessions.mockResolvedValue(undefined);

    expect(await retrySessionCacheCleanup("user_1")).toBe(true);
    expect(mocks.deleteUserSessions).toHaveBeenCalledWith("user_1");
  });

  test("reports failure without throwing when the store is still failing, logging no message", async () => {
    mocks.deleteUserSessions.mockRejectedValue(new Error("Socket closed for revoked-sessions-before-user_1"));
    const { logger } = await import("@formbricks/logger");

    expect(await retrySessionCacheCleanup("user_1")).toBe(false);
    expect(logger.error).toHaveBeenCalledWith(
      { userId: "user_1", err: expect.objectContaining({ errName: "Error" }) },
      expect.any(String)
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("Socket closed");
  });
});
