import {
  NARROW,
  WORKSPACE_GRANT,
  approve,
  approveAccess,
  consentRow,
  ctx,
  endedTokensBeyondConsent,
  mocks,
  oauthQuery,
  ownRow,
  thisSecond,
} from "./__mocks__/oauth-grant-revocation-setup";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  reconcileMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { resolveMcpGrantSelection } from "@/modules/mcp/access-options";
import { MCP_GRANT_NOT_SAVED_CODE, MCP_GRANT_SELECTION_UNAVAILABLE_CODE } from "./mcp-grant-consent-errors";
import { revokeTokensBeyondConsentAfterHandler } from "./oauth-grant-revocation";

describe("revokeTokensBeyondConsentAfterHandler", () => {
  beforeEach(() => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    mocks.getOAuthProviderState.mockResolvedValue({ query: oauthQuery });
    mocks.consents = [ownRow("consent-1", NARROW, new Date("2026-10-08T10:00:00Z"))];
  });

  test("on a same-second tie, a widening re-approval keeps what the user approved", async () => {
    const WIDE = ["surveys:read", "responses:read", "offline_access"];
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "client-1", scope: WIDE.join(" ") }).toString(),
    });
    const sameSecond = thisSecond();
    mocks.consents = [consentRow("consent-a", NARROW, sameSecond), ownRow("consent-b", WIDE, sameSecond)];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });

  test("on a same-second tie, the scopes accepted in the body name the row the approval wrote", async () => {
    const sameSecond = thisSecond();
    // The query asked for every scope; the user accepted NARROW only, so NARROW is what was stored.
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({
        client_id: "client-1",
        scope: "surveys:read responses:read offline_access",
      }).toString(),
    });
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      ownRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", { accept: true, scope: NARROW.join(" ") }, { redirect: true })
    );

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
  });

  test("on a same-second tie after a refused request, names no write and keeps what every row allows", async () => {
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", NARROW, sameSecond),
      consentRow("consent-b", ["surveys:read", "responses:read", "offline_access"], sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/update-consent",
        { id: "consent-b", update: { scopes: ["nope"] } },
        new APIError("BAD_REQUEST")
      )
    );

    // The refused request wrote nothing, so the wide row it named isn't trusted as the latest write.
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-a" } },
    });
  });

  test("ignores a malformed scope in the body rather than failing", async () => {
    await revokeTokensBeyondConsentAfterHandler(ctx("/oauth2/consent", { accept: true, scope: 1 }));

    expect(logger.error).not.toHaveBeenCalled();
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("on a same-second tie from an earlier write, trusts no row and keeps what every tied row allows", async () => {
    // The approval's scopes match consent-a, but both rows were stamped long before this request, as
    // when an accepted path (a prompt=login bounce) writes nothing.
    const earlier = new Date(Date.now() - 60_000);
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], earlier),
      consentRow("consent-b", NARROW, earlier),
    ];
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({
        client_id: "client-1",
        scope: "surveys:read responses:read offline_access",
      }).toString(),
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
      where: { id: "consent-a" },
      data: { scopes: NARROW },
    });
  });

  test("on a same-second tie no write can be named, so keeps what every tied row allows", async () => {
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "client-1", scope: "openid" }).toString(),
    });
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      consentRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
      where: { id: "consent-a" },
      data: { scopes: NARROW },
    });
  });

  test("on a same-second tie, update-consent keeps the row it updated", async () => {
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", NARROW, sameSecond),
      ownRow("consent-b", ["surveys:read", "responses:read", "offline_access"], sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/update-consent", { id: "consent-b", update: { scopes: [] } }, { id: "consent-b" })
    );

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
  });

  test("warns when an accepted approval can't be mapped to its client", async () => {
    mocks.getOAuthProviderState.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(logger.warn).toHaveBeenCalledWith({ userId: "user-1" }, expect.any(String));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("reconciles an update-consent through the consent it names", async () => {
    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/update-consent", { id: "consent-1", update: { scopes: NARROW } }, { id: "consent-1" })
    );

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("still reconciles when the provider's answer is an error, since the consent may be written", async () => {
    await revokeTokensBeyondConsentAfterHandler(approve(new APIError("BAD_REQUEST")));

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("leaves a skipConsent client alone: the provider issues its tokens without consulting consent", async () => {
    mocks.consents = [consentRow("consent-1", NARROW, new Date(2_000), true)];

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("retries a failure once, logging the first one, so a transient error doesn't leave tokens behind", async () => {
    mocks.tx.$executeRaw.mockResolvedValue(1).mockRejectedValueOnce(new Error("deadlock detected"));

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }), userId: "user-1" }),
      expect.any(String)
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", clientId: "client-1" }),
      expect.any(String)
    );
  });

  test("fails an approval whose grant can't be saved, without logging the error's message", async () => {
    mocks.tx.$executeRaw.mockRejectedValue(new Error("connection reset for answer 'secret'"));

    const thrown = await revokeTokensBeyondConsentAfterHandler(approve()).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(APIError);
    expect((thrown as APIError).statusCode).toBe(500);
    expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
    expect(logger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ errName: "Error" }), userId: "user-1" },
      expect.any(String)
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("secret");
  });

  test("logs a failed update-consent instead of failing it: it saves no grant", async () => {
    mocks.tx.$executeRaw.mockRejectedValue(new Error("connection reset"));

    await expect(
      revokeTokensBeyondConsentAfterHandler(
        ctx("/oauth2/update-consent", { id: "consent-1", update: { scopes: NARROW } }, { id: "consent-1" })
      )
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }), userId: "user-1" }),
      expect.stringContaining("refresh check still applies")
    );
  });

  test("leaves a client without a consent row alone: skipConsent clients and revokes aren't its job", async () => {
    mocks.consents = [];

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  describe("an approval that chooses organization & workspace access", () => {
    beforeEach(() => {
      mocks.grantRows = [WORKSPACE_GRANT];
      vi.mocked(resolveMcpGrantSelection).mockReset();
      mocks.tx.mcpGrant.upsert.mockResolvedValue({ ...WORKSPACE_GRANT, permissions: { surveys: "read" } });
    });

    test("locks the user's row, then the grant and the consents, and narrows SpiceDB only once nothing can refuse, then saves", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "ok",
        access: { access: "workspaces", workspaceIds: ["ws-1"] },
      });

      await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "workspaces", workspaceIds: ["ws-1"] })
      );

      // The user's row first, the order a member removal takes it in before this user's grant and consents.
      expect(mocks.sequence).toEqual(["share user", "lock grant", "lock consents", "delete relationships"]);
      expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledWith(
        expect.objectContaining({ id: "grant-1", workspaceIds: ["ws-1", "ws-2"] }),
        { access: "workspaces", workspaceIds: ["ws-1"] }
      );
      expect(mocks.tx.mcpGrantWorkspace.deleteMany).toHaveBeenCalledWith({
        where: { grantId: "grant-1", workspaceId: { notIn: ["ws-1"] } },
      });
      // What the save adds is projected after the commit.
      expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: ["grant-1"] });
      // The reconciler can hold the grant row for 30 s; the save allows for that, then 15 s of its own.
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 45_000 });
    });

    // A refusal after the SpiceDB delete would commit unchanged rows over relationships that no longer
    // match them, and nothing would repair it: the cap check runs first.
    test("refuses a grant the scopes leave nothing of without narrowing SpiceDB", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "ok",
        access: { access: "workspaces", workspaceIds: ["ws-1"] },
      });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        ctx(
          "/oauth2/consent",
          {
            accept: true,
            mcp_grant: { permissions: { workflows: "read" }, access: "workspaces", workspaceIds: ["ws-1"] },
          },
          { redirect: true, url: "https://client/cb" }
        )
      ).catch((error: unknown) => error);

      expect((thrown as APIError).statusCode).toBe(400);
      expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    });

    test("refuses a selection the user can't make with a 422, and saves nothing", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "unavailable", field: "workspaceIds" });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "workspaces", workspaceIds: ["ws-foreign"] })
      ).catch((error: unknown) => error);

      expect((thrown as APIError).statusCode).toBe(422);
      expect((thrown as APIError).body).toMatchObject({
        error: "invalid_request",
        error_description: "Pick only workspaces you have access to.",
        code: MCP_GRANT_SELECTION_UNAVAILABLE_CODE,
      });
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
      expect(mocks.sequence).not.toContain("lock consents");
    });

    test("names organizations when the refused selection is of organizations", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "unavailable",
        field: "organizationIds",
      });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "organizations", organizationIds: ["org-foreign"] })
      ).catch((error: unknown) => error);

      expect((thrown as APIError).body).toMatchObject({
        error_description: "Pick only organizations you have access to.",
      });
    });

    test("fails the approval, changing nothing, when SpiceDB can't apply the narrowing, and repairs the grant", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
      vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));
      vi.mocked(prisma.mcpGrant.findUnique).mockResolvedValue(WORKSPACE_GRANT as never);

      const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
        (error: unknown) => error
      );

      expect((thrown as APIError).statusCode).toBe(500);
      expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
      // Tried twice, each time the last step before the grant write, which never ran; each attempt's
      // transaction rolls back what it locked and folded.
      expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledTimes(2);
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      // The grant is reconciled from its committed rows after each failed attempt.
      expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: ["grant-1"] });
    });

    test("doesn't touch a skipConsent client's grant from a crafted approval", async () => {
      mocks.tx.oauthClient.findUnique.mockResolvedValue({ skipConsent: true });

      await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" }));

      expect(mocks.sequence).toEqual([]);
      expect(resolveMcpGrantSelection).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    });
  });
});
