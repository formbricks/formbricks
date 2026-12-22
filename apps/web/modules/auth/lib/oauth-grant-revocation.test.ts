import {
  ORG_GRANT,
  WIDE,
  consentRow,
  consentWith,
  ctx,
  endedTokensBeyondConsent,
  expectApiError,
  mocks,
  refreshCtx,
  storedRow,
} from "./__mocks__/oauth-grant-revocation-setup";
import { APIError } from "better-auth/api";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  reconcileMcpGrantRelationships,
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import {
  revokeMcpClient,
  revokeOAuthConsentBeforeHandler,
  revokeOAuthConsentGrant,
} from "./mcp-grant-revocation";
import { requireOAuthConsentOnRefreshAfterHandler } from "./oauth-refresh-check";
import { markOAuthRevocation, readOAuthRevocationTime } from "./oauth-revocation-marker";

describe("revokeOAuthConsentGrant", () => {
  test("deletes the client's grant, then its consents, then revokes its tokens, scoped to the user", async () => {
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    const result = await revokeOAuthConsentGrant({ userId: "user-1", consentId: "consent-1" });

    expect(result).toEqual({
      consentsDeleted: 1,
      refreshTokensRevoked: 2,
      accessTokensRevoked: 0,
      grants: [
        expect.objectContaining({ id: "grant-1", access: "organizations", organizationIds: ["org-1"] }),
      ],
      // Prepared in the revoking transaction, from the organizations the grant reached as it ended.
      grantAudits: [
        expect.objectContaining({
          action: "deleted",
          before: expect.objectContaining({ id: "grant-1" }),
          after: null,
          organizationIds: ["org-1"],
        }),
      ],
    });
    expect(prisma.oauthConsent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "consent-1", userId: "user-1" } })
    );
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    for (const model of [mocks.tx.oauthRefreshToken, mocks.tx.oauthAccessToken]) {
      expect(model.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revoked: null },
        data: { revoked: expect.any(Date) },
      });
    }
    // A reconciling pass can hold the grant row for 30 s: Revoke waits that out rather than fail.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    // Grant first, the order every path that locks both takes; then the consent delete, which takes the
    // row locks a racing refresh's FOR SHARE read waits on, before the tokens.
    expect(mocks.calls).toEqual([
      "delete grant",
      "delete consent",
      "revoke refresh tokens",
      "revoke access tokens",
    ]);
    expect(mocks.sequence).toEqual(["lock user", "lock grant", "lock consents"]);
    // No SpiceDB call before the commit; the relationships go after it.
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([
      expect.objectContaining({ id: "grant-1" }),
    ]);
    expect(reconcileMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("returns null and writes nothing for a consent the user doesn't own", async () => {
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue(null);

    expect(await revokeOAuthConsentGrant({ userId: "user-1", consentId: "someone-elses" })).toBeNull();
    expect(mocks.calls).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("revokeMcpClient", () => {
  test("revokes a skipConsent client, which has a grant and no consent", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);
    mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });

    const result = await revokeMcpClient({ userId: "user-1", clientId: "client-1" });

    expect(result).toMatchObject({
      consentsDeleted: 0,
      grants: [expect.objectContaining({ id: "grant-1" })],
    });
    // Its pending sign-in codes are marked before the transaction that ends the rest.
    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1", clientId: "client-1" });
    expect(vi.mocked(markOAuthRevocation).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
    );
    expect(mocks.tx.oauthRefreshToken.updateMany).toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledTimes(1);
  });

  test("returns null for a client the user has neither a grant nor a consent for", async () => {
    mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });

    await expect(revokeMcpClient({ userId: "user-1", clientId: "someone-elses" })).resolves.toBeNull();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("still answers once committed when removing the relationships fails", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);
    vi.mocked(removeDeletedMcpGrantRelationships).mockRejectedValue(new Error("spicedb down"));

    await expect(revokeMcpClient({ userId: "user-1", clientId: "client-1" })).resolves.toMatchObject({
      grants: [expect.objectContaining({ id: "grant-1" })],
    });
  });
});

describe("revokeOAuthConsentBeforeHandler", () => {
  test("leaves every other path to Better Auth", async () => {
    expect(await revokeOAuthConsentBeforeHandler(ctx("/oauth2/token", {}))).toBeUndefined();
    expect(mocks.getSessionFromCtx).not.toHaveBeenCalled();
  });

  test("refuses without a session", async () => {
    mocks.getSessionFromCtx.mockResolvedValue(null);

    await expectApiError(
      revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "c" })),
      "UNAUTHORIZED"
    );
  });

  test.each([{}, { id: "" }, { id: 42 }])("answers 404 for a missing or malformed id: %j", async (body) => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });

    await expectApiError(revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", body)), "NOT_FOUND");
    expect(prisma.oauthConsent.findFirst).not.toHaveBeenCalled();
  });

  test("answers 404 when the consent isn't the caller's", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue(null);

    await expectApiError(
      revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" })),
      "NOT_FOUND"
    );
  });

  test("revokes and short-circuits the upstream endpoint", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);

    expect(await revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" }))).toEqual(
      {
        success: true,
      }
    );
    expect(mocks.calls).toContain("revoke refresh tokens");
  });
});

describe("requireOAuthConsentOnRefreshAfterHandler", () => {
  beforeEach(() => {
    // The client has a grant unless a test says otherwise.
    mocks.grantRows = [ORG_GRANT];
  });

  // The grant before the consent rows, the order every path that locks both takes (ADR-0041). `FOR
  // SHARE`, so refreshes don't wait on each other, but a revoke or a save waits on them.
  test("locks the grant FOR SHARE before it locks any consent row", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).toEqual(["share user", "share grant", "lock consents"]);
  });

  test.each([
    ["another path", ctx("/oauth2/consent", { grant_type: "refresh_token", refresh_token: "fbor_x" })],
    ["another grant", ctx("/oauth2/token", { grant_type: "authorization_code", code: "c" })],
    ["no refresh token", ctx("/oauth2/token", { grant_type: "refresh_token" })],
    ["a refresh upstream already refused", refreshCtx("fbor_x", new APIError("BAD_REQUEST"))],
  ])("does nothing for %s", async (_label, hookCtx) => {
    await requireOAuthConsentOnRefreshAfterHandler(hookCtx);
    expect(prisma.oauthRefreshToken.findUnique).not.toHaveBeenCalled();
  });

  test("looks the presented token up by the provider's stored hash", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);

    await requireOAuthConsentOnRefreshAfterHandler(refreshCtx());

    const hash = createHash("sha256").update("raw-token").digest("base64url");
    expect(prisma.oauthRefreshToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { token: hash } })
    );
  });

  test("lets the refresh through while the consent covers the token's scopes", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith([...WIDE, "workflows:read"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("bounds the token by the newest consent row when a race left two", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    // The older row still has the wide scopes; the newer one, the user's latest decision, doesn't.
    consentWith(["surveys:read", "offline_access"], WIDE);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("revokes the grant and refuses the refresh once the consent is gone", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith();

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
  });

  test("ends the tokens beyond a narrowed consent, and the presented grant, and refuses the refresh", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(["surveys:read", "offline_access"]);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(endedTokensBeyondConsent()).toBe(true);
    // Only a full revoke touches every token the client holds; a narrowing leaves the rest alone.
    expect(mocks.tx.oauthRefreshToken.updateMany).not.toHaveBeenCalled();
  });

  test("bounds the token by the newest row even when an older duplicate is narrower", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    // The newest row, the user's latest decision, re-approved the wide scopes.
    consentWith(WIDE, ["surveys:read", "offline_access"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("picks the newest row by its timestamp, not by the order the rows come back in", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(["surveys:read", "offline_access"], WIDE);
    mocks.consents.reverse();

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("bounds the token by what every row allows when the newest rows were written in the same second", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    const sameSecond = new Date("2026-10-08T10:00:59Z");
    mocks.consents = [
      consentRow("consent-0", WIDE, sameSecond),
      consentRow("consent-1", ["surveys:read", "offline_access"], sameSecond),
    ];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("refuses a covered token whose grant holds another token beyond the consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(),
      scopes: ["surveys:read", "offline_access"],
    } as never);
    consentWith(["surveys:read", "offline_access"]);
    mocks.grantBeyond = true;

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("lets a covered token through when its whole grant fits the consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(),
      scopes: ["surveys:read", "offline_access"],
    } as never);
    consentWith(["surveys:read", "offline_access"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("lets a skipConsent client, which never has a consent row, refresh while it has a grant", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(true) as never);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).toEqual(["share user", "share grant"]);
    expect(mocks.calls).toEqual([]);
  });

  // Revoke deleted it, or a previous release connected the client: the refresh may have rotated before a
  // Revoke and inserted its token after it, so nothing the client holds may stay live.
  test("refuses a skipConsent client's refresh without a grant, and revokes its tokens", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(true) as never);
    mocks.grantRows = [];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.sequence).toEqual(["share user", "share grant"]);
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
  });

  // A client that asked for no MCP scope was given no grant: its refresh checks the consent alone.
  test.each([
    ["a consented client", false],
    ["a skipConsent client", true],
  ])("lets %s with no MCP scope refresh without a grant", async (_label, skipConsent) => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(skipConsent),
      scopes: ["openid", "offline_access"],
    } as never);
    consentWith(["openid", "offline_access"]);
    mocks.grantRows = [];

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).not.toContain("share grant");
    expect(mocks.calls).toEqual([]);
  });

  // A skipConsent client with no MCP scope has neither a grant nor a consent: the user's row orders its
  // refresh against a Revoke, and a Revoke's mark covering the presented token ends what the refresh issued.
  test("refuses an identity-only skipConsent refresh a Revoke covers, under the user's row", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(true),
      scopes: ["openid", "offline_access"],
    } as never);
    vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T10:00:01Z").getTime());

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.sequence).toEqual(["share user"]);
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
    // The user's row can be held by a Revoke (of any client) waiting behind a reconciling pass for 30 s:
    // on the default 20 s budget this refresh would fail after rotating, losing this client's token.
    expect(prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { timeout: 35_000 });
  });

  // A Revoke whose token update missed the presented token (it rotated meanwhile), then a new approval: the
  // grant and consent pass, and only the mark tells the token was revoked. Its chain ends, not the client's
  // other tokens, which may be the new approval's.
  test.each([
    ["a consented client", false],
    ["a skipConsent client", true],
  ])(
    "refuses %s's refresh a Revoke covers, though a grant stands, and ends that token's chain",
    async (_label, skipConsent) => {
      vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(skipConsent) as never);
      consentWith(WIDE);
      vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T10:00:01Z").getTime());

      await expectApiError(
        requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
        "BAD_REQUEST",
        "invalid_grant"
      );
      expect(mocks.sequence[0]).toBe("share user");
      expect(endedTokensBeyondConsent()).toBe(true);
      expect(mocks.calls).not.toContain("revoke refresh tokens");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "token_revoked" }),
        "OAuth refresh refused: its consent or grant no longer covers it"
      );
    }
  );
});
