import {
  NARROW,
  ORG_GRANT,
  WIDE,
  approve,
  consentRow,
  consentWith,
  ctx,
  endedTokensBeyondConsent,
  expectApiError,
  mocks,
  oauthQuery,
  ownRow,
  refreshCtx,
  storedRow,
  thisSecond,
} from "./__mocks__/oauth-grant-revocation-setup";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { MCP_GRANT_BEYOND_SCOPES_CODE } from "./mcp-grant-consent-errors";
import {
  finishRevokedMcpGrants,
  revokeAllUserOAuthGrants,
  revokeOAuthConsentBeforeHandler,
} from "./mcp-grant-revocation";
import { revokeTokensBeyondConsentAfterHandler } from "./oauth-grant-revocation";
import { requireOAuthConsentOnRefreshAfterHandler } from "./oauth-refresh-check";
import { markOAuthRevocation, readOAuthRevocationTime } from "./oauth-revocation-marker";

describe("requireOAuthConsentOnRefreshAfterHandler", () => {
  beforeEach(() => {
    // The client has a grant unless a test says otherwise.
    mocks.grantRows = [ORG_GRANT];
  });

  test("lets a token issued after the last Revoke, beyond the clock skew, refresh", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T09:59:54Z").getTime());

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test.each([
    ["a token without the provider's prefix", "raw-token"],
    ["a token that matches no stored row", "fbor_unknown"],
  ])("fails closed on %s", async (_label, token) => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(null);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx(token)),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("ends a grantless client's consent and tokens, never locking the grant after them, and refuses", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    mocks.grantRows = [];
    mocks.tx.mcpGrant.findUnique.mockResolvedValue(null);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    // Read again once the consent rows are locked, without a lock: no grant can appear while they're held.
    expect(mocks.tx.mcpGrant.findUnique).toHaveBeenCalledTimes(1);
    expect(mocks.sequence).toEqual(["share user", "share grant", "lock consents"]);
    expect(mocks.calls).toEqual(["delete consent", "revoke refresh tokens", "revoke access tokens"]);
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    // There was no grant, so nothing to remove from SpiceDB or to audit.
    expect(mocks.tx.mcpGrant.deleteMany).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
    expect(queueAuditEventBackground).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "grant_missing", consentsDeleted: 1 }),
      expect.any(String)
    );
  });

  test("lets the refresh through when an approval saved the grant while the consent rows were locked", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    mocks.grantRows = [];
    mocks.tx.mcpGrant.findUnique.mockResolvedValue({ id: "grant-1" });

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
  });

  test("treats a grantless refresh with no consent row left as a revoked consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith();
    mocks.grantRows = [];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    // No grant re-read and no consent delete: there is nothing to end but the tokens.
    expect(mocks.tx.mcpGrant.findUnique).not.toHaveBeenCalled();
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "consent_revoked" }),
      expect.any(String)
    );
  });
});

describe("revokeAllUserOAuthGrants", () => {
  test("deletes grants, then consents, then revokes tokens, returning each grant ready to audit", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    const result = await revokeAllUserOAuthGrants(mocks.tx as never, "user-1");

    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1" });
    expect(mocks.calls).toEqual([
      "delete grant",
      "delete consent",
      "revoke access tokens",
      "revoke refresh tokens",
    ]);
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(result).toMatchObject({ consentsDeleted: 1, grantsDeleted: 1 });
    expect(result.grantAudits).toEqual([
      {
        action: "deleted",
        before: expect.objectContaining({ id: "grant-1", access: "organizations" }),
        after: null,
        organizationIds: ["org-1"],
        workspaceOrganizationIds: {},
      },
    ]);
    // SpiceDB and audits are the caller's job once it commits.
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
    expect(queueAuditEventBackground).not.toHaveBeenCalled();
  });
});

describe("finishRevokedMcpGrants", () => {
  const record = {
    action: "deleted" as const,
    before: {
      id: "grant-1",
      userId: "user-1",
      clientId: "client-1",
      permissions: {},
      access: "all" as const,
    },
    after: null,
    organizationIds: ["org-1"],
    workspaceOrganizationIds: {},
  };

  test("removes the grants' relationships and audits them by the system", async () => {
    await finishRevokedMcpGrants([record]);

    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([record.before]);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system", organizationId: "org-1", action: "deleted" })
    );
  });

  // A member removed or a role changed by an owner: the entries name the owner, not the system.
  test("audits them by the user who caused them, when there is one", async () => {
    await finishRevokedMcpGrants([record], { actorUserId: "owner-1" });

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "owner-1", userType: "user", organizationId: "org-1" })
    );
  });
});

describe("revokeOAuthConsentBeforeHandler audit", () => {
  test("audits each grant the revoke deleted, as the signed-in user", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" }));

    expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetId: "grant-1",
        organizationId: "org-1",
        userId: "user-1",
        userType: "user",
        newObject: expect.objectContaining({ after: null }),
      })
    );
  });
});

describe("revokeTokensBeyondConsentAfterHandler", () => {
  beforeEach(() => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    mocks.getOAuthProviderState.mockResolvedValue({ query: oauthQuery });
    mocks.consents = [ownRow("consent-1", NARROW, new Date("2026-10-08T10:00:00Z"))];
  });

  test.each([
    ["another path", ctx("/oauth2/token", { accept: true, oauth_query: oauthQuery })],
    ["a denied approval", ctx("/oauth2/consent", { accept: false, oauth_query: oauthQuery })],
    ["an update-consent without an id", ctx("/oauth2/update-consent", { update: { scopes: NARROW } })],
  ])("does nothing for %s", async (_label, hookCtx) => {
    await revokeTokensBeyondConsentAfterHandler(hookCtx);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("does nothing when the provider holds no authorization request", async () => {
    mocks.getOAuthProviderState.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("reads the client from the provider's request state, not the request body", async () => {
    await revokeTokensBeyondConsentAfterHandler(ctx("/oauth2/consent", { accept: true }));

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("reconciles only the client the provider's state names", async () => {
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "another-client", scope: NARROW.join(" ") }).toString(),
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("does nothing without a session", async () => {
    mocks.getSessionFromCtx.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("ends the approved client's tokens beyond the stored consent", async () => {
    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(endedTokensBeyondConsent()).toBe(true);
    // A single consent row: nothing to fold.
    expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalled();
  });

  // A chosen grant the consent's scopes leave nothing of would connect a client that can do nothing.
  test("refuses a grant the client's scopes leave nothing of, with a 400, and saves nothing", async () => {
    const thrown = await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/consent",
        { accept: true, oauth_query: oauthQuery, mcp_grant: { permissions: { workflows: "read" } } },
        { redirect: true, url: "https://client/cb" }
      )
    ).catch((error: unknown) => error);

    expect((thrown as APIError).statusCode).toBe(400);
    expect((thrown as APIError).body).toMatchObject({
      error: "invalid_request",
      code: MCP_GRANT_BEYOND_SCOPES_CODE,
    });
    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
  });

  // A client that asked for no MCP scope could do nothing with a grant: none is stored.
  test("stores no grant for an approval whose scopes map to no MCP permission", async () => {
    mocks.consents = [
      consentRow("consent-1", ["openid", "offline_access"], new Date("2026-10-08T10:00:00Z")),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
  });

  // Audited from what the approval's transaction read (the user's organizations as it saved), and queued
  // only once it has committed, as Edit and Revoke are.
  test("audits the grant an approval saves from its transaction's reads, after the commit", async () => {
    mocks.tx.membership.findMany.mockResolvedValue([{ userId: "user-1", organizationId: "org-1" }]);
    vi.mocked(prisma.$transaction).mockImplementationOnce((async (run: (tx: unknown) => unknown) => {
      const result = await run(mocks.tx);
      mocks.sequence.push("commit");
      return result;
    }) as never);
    vi.mocked(queueAuditEventBackground).mockImplementation(() => {
      mocks.sequence.push("audit");
      return Promise.resolve();
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.stringMatching(/^(created|updated)$/),
        targetType: "mcpGrant",
        targetId: "grant-1",
        userId: "user-1",
        organizationId: "org-1",
      })
    );
    expect(mocks.sequence.slice(mocks.sequence.indexOf("commit"))).toEqual(["commit", "audit"]);
  });

  test("audits the grant an approval with no MCP scope ends, filed where it reached", async () => {
    mocks.consents = [ownRow("consent-1", ["openid", "offline_access"], thisSecond())];
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", { accept: true, oauth_query: oauthQuery, scope: "openid offline_access" })
    );

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "mcpGrant",
        targetId: "grant-1",
        organizationId: "org-1",
      })
    );
  });

  // Dependencies are hints (spec story 16): a grant giving Charts without Feedback records is saved as
  // chosen, and the chart tools answer "not permitted" naming what they need.
  test("saves a grant that leaves a permission's dependency out, as chosen", async () => {
    mocks.consents = [
      ownRow("consent-1", ["dashboards:read", "feedbackRecords:read"], new Date("2026-10-08T10:00:00Z")),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/consent",
        {
          accept: true,
          oauth_query: oauthQuery,
          scope: "dashboards:read feedbackRecords:read",
          mcp_grant: { permissions: { charts: "read" } },
        },
        { redirect: true, url: "https://client/cb" }
      )
    );

    expect(mocks.tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ permissions: { charts: "read" } }),
      })
    );
  });

  test("folds duplicate consent rows into the newest, so /authorize can't read a stale wider one", async () => {
    mocks.consents = [
      consentRow("consent-old", ["surveys:read", "responses:read", "offline_access"], new Date(1_000)),
      consentRow("consent-new", NARROW, new Date(2_000)),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-new" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });

  // Two tabs approve the same client: the later write owns the decision, and its own hook saves its grant.
  test("saves no grant for an approval whose consent another tab's approval has since rewritten", async () => {
    // Same scopes, same row: only the write the adapter recorded tells this request's approval apart.
    mocks.consents = [consentRow("consent-1", NARROW, thisSecond())];
    mocks.ownWrites.add(`consent-1@${thisSecond().getTime() - 1000}`);

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", {
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { surveys: "read" } },
      })
    );

    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("leaves duplicate consents unfolded when it refuses the approval", async () => {
    mocks.consents = [
      ownRow("consent-1", NARROW, thisSecond()),
      consentRow("consent-old", ["surveys:read", "responses:read", "offline_access"], new Date(2_000)),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", {
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { workflows: "read" } },
      })
    ).catch(() => undefined);

    expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: "consent-1" } }) })
    );
  });

  test("on a same-second tie, keeps the row the approval just wrote", async () => {
    const sameSecond = thisSecond();
    // The approval asked for NARROW (the signed query's scope), so the NARROW row is the one it wrote.
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      ownRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });
});
