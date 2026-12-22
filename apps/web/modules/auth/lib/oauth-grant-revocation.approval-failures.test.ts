import {
  NARROW,
  ORG_GRANT,
  WORKSPACE_GRANT,
  approveAccess,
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
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { resolveMcpGrantSelection } from "@/modules/mcp/access-options";
import { MCP_GRANT_NOT_SAVED_CODE } from "./mcp-grant-consent-errors";
import { revokeOAuthGrantsAfterPasswordReset } from "./mcp-grant-revocation";
import { snapshotConsentBeforeApprovalHandler } from "./oauth-consent-change";
import { readConsentPreimages } from "./oauth-consent-writes";
import { revokeTokensBeyondConsentAfterHandler } from "./oauth-grant-revocation";
import { markOAuthRevocation } from "./oauth-revocation-marker";

describe("revokeTokensBeyondConsentAfterHandler", () => {
  beforeEach(() => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    mocks.getOAuthProviderState.mockResolvedValue({ query: oauthQuery });
    mocks.consents = [ownRow("consent-1", NARROW, new Date("2026-10-08T10:00:00Z"))];
  });

  describe("an approval that chooses organization & workspace access", () => {
    beforeEach(() => {
      mocks.grantRows = [WORKSPACE_GRANT];
      vi.mocked(resolveMcpGrantSelection).mockReset();
      mocks.tx.mcpGrant.upsert.mockResolvedValue({ ...WORKSPACE_GRANT, permissions: { surveys: "read" } });
    });

    describe("a failed approval leaves the consent as it was", () => {
      const WIDE_SCOPES = ["surveys:read", "responses:read", "offline_access"];
      const RESOURCE = "https://formbricks.test/api/mcp";
      const approvalBody = (access: Record<string, unknown>) => ({
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { surveys: "read" }, ...access },
      });
      /** The before-hook's read, then the provider's write (`mocks.consents`), then the after-hook. */
      const approveWith = async (
        previous: Record<string, unknown>[],
        access: Record<string, unknown>
      ): Promise<unknown> => {
        vi.mocked(prisma.oauthConsent.findMany).mockResolvedValue(previous as never);
        await snapshotConsentBeforeApprovalHandler(ctx("/oauth2/consent", approvalBody(access)));
        return revokeTokensBeyondConsentAfterHandler(
          ctx("/oauth2/consent", approvalBody(access), { redirect: true, url: "https://client/cb" })
        ).catch((error: unknown) => error);
      };
      const PREVIOUS = {
        id: "consent-1",
        scopes: WIDE_SCOPES,
        resources: [RESOURCE],
        requestedUserInfoClaims: [],
        updatedAt: new Date("2026-10-01T00:00:00Z"),
      };

      beforeEach(() => {
        // What the provider wrote before the after-hook ran: this approval's narrower scopes.
        mocks.consents = [ownRow("consent-1", NARROW, thisSecond())];
      });

      test("snapshots the session user's consent rows for the signed query's client", async () => {
        vi.mocked(prisma.oauthConsent.findMany).mockResolvedValue([] as never);

        await snapshotConsentBeforeApprovalHandler(ctx("/oauth2/consent", approvalBody({ access: "all" })));

        expect(mocks.verifyOAuthQueryParams).toHaveBeenCalledWith(oauthQuery, undefined);
        expect(prisma.oauthConsent.findMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1" },
          select: { id: true, scopes: true, resources: true, requestedUserInfoClaims: true, updatedAt: true },
        });
      });

      test.each([
        ["another path", () => ctx("/oauth2/update-consent", approvalBody({ access: "all" }))],
        ["a Deny", () => ctx("/oauth2/consent", { ...approvalBody({ access: "all" }), accept: false })],
        ["a query without its signature", () => ctx("/oauth2/consent", { accept: true })],
        [
          "a query whose signature doesn't verify",
          () => {
            mocks.verifyOAuthQueryParams.mockResolvedValue(false);
            return ctx("/oauth2/consent", approvalBody({ access: "all" }));
          },
        ],
        [
          "no session",
          () => {
            mocks.getSessionFromCtx.mockResolvedValue(null);
            return ctx("/oauth2/consent", approvalBody({ access: "all" }));
          },
        ],
      ])("snapshots nothing for %s", async (_case, hookCtx) => {
        await snapshotConsentBeforeApprovalHandler(hookCtx());

        expect(prisma.oauthConsent.findMany).not.toHaveBeenCalled();
      });

      test("a 422 deletes the consent a new client's approval created, under the grant's lock, in its transaction", async () => {
        mocks.grantRows = [];
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });

        const thrown = await approveWith([], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect((thrown as APIError).statusCode).toBe(422);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
        expect(mocks.sequence).toEqual(["share user", "lock grant", "lock consents"]);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      });

      test("a 422 puts a re-approval's narrowed consent back to the scopes it had", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });

        const thrown = await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect((thrown as APIError).statusCode).toBe(422);
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: {
            scopes: WIDE_SCOPES,
            resources: [RESOURCE],
            requestedUserInfoClaims: [],
            updatedAt: PREVIOUS.updatedAt,
          },
        });
        expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalled();
        // Nothing beyond the consent ended: the consent the tokens were issued under is back.
        expect(endedTokensBeyondConsent()).toBe(false);
      });

      test("a 500 deletes the consent a new client's approval created, in a transaction of its own", async () => {
        mocks.grantRows = [];
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));

        const thrown = await approveWith([], { access: "all" });

        expect((thrown as APIError).statusCode).toBe(500);
        expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
        // Two attempts, then the compensation, which takes the grant's lock before the consent rows.
        expect(prisma.$transaction).toHaveBeenCalledTimes(3);
        expect(mocks.sequence.slice(-2)).toEqual(["share grant", "lock consents"]);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenLastCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
      });

      test("a 500 puts a narrowing re-approval's consent back when SpiceDB can't apply the narrowing", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "ok",
          access: { access: "workspaces", workspaceIds: ["ws-1"] },
        });
        vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));

        const thrown = await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-1"] });

        expect((thrown as APIError).statusCode).toBe(500);
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: expect.objectContaining({ scopes: WIDE_SCOPES, updatedAt: PREVIOUS.updatedAt }),
        });
        expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      });

      // Another tab saved between this request's snapshot and its write: what the write replaced is put
      // back, not what the snapshot read.
      test("puts back what the provider's write replaced, over what the snapshot read", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        const replacedByWrite = { ...PREVIOUS, scopes: NARROW, updatedAt: new Date("2026-10-02T00:00:00Z") };
        vi.mocked(readConsentPreimages).mockResolvedValueOnce({
          replaced: [replacedByWrite],
          createdIds: new Set(),
        });

        await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: {
            scopes: NARROW,
            resources: [RESOURCE],
            requestedUserInfoClaims: [],
            updatedAt: replacedByWrite.updatedAt,
          },
        });
      });

      test("deletes a row the provider's write created, though the snapshot read it", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        vi.mocked(readConsentPreimages).mockResolvedValueOnce({
          replaced: [],
          createdIds: new Set(["consent-1"]),
        });

        await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
      });

      test("restores the rows the snapshot holds, deletes those it doesn't, and recreates none", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        mocks.consents = [
          ownRow("consent-1", NARROW, thisSecond()),
          ownRow("consent-gone", NARROW, thisSecond()),
        ];

        await approveWith([PREVIOUS, { ...PREVIOUS, id: "consent-deleted-since" }], { access: "all" });

        // A row deleted since the snapshot isn't recreated; one created since is deleted.
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledTimes(1);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-gone"] } },
        });
      });

      test("warns, and still fails the approval, when no snapshot names the client", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));

        const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
          (error: unknown) => error
        );

        expect((thrown as APIError).statusCode).toBe(500);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ userId: "user-1" }),
          "OAuth approval failed but no snapshot of its consent was read; the consent stays as written"
        );
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
      });

      test("logs, and still fails the approval, when restoring the consent fails", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));
        mocks.tx.oauthConsent.update.mockRejectedValue(new Error("connection reset"));

        const thrown = await approveWith([PREVIOUS], { access: "all" });

        expect((thrown as APIError).statusCode).toBe(500);
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ userId: "user-1", clientId: "client-1" }),
          "OAuth approval failed and restoring its consent failed too"
        );
      });
    });

    test("keeps going when reconciling the grant after a failure fails too", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
      vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));
      vi.mocked(prisma.mcpGrant.findUnique).mockRejectedValue(new Error("db down"));

      const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
        (error: unknown) => error
      );

      expect((thrown as APIError).statusCode).toBe(500);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1" }),
        "Reconciling an MCP grant after a failed approval failed"
      );
    });
  });
});

describe("revokeOAuthGrantsAfterPasswordReset (ENG-7364)", () => {
  test("ends the user's grants, consents and tokens, then settles the deleted grants as the system", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeOAuthGrantsAfterPasswordReset("user-1");

    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1" });
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(mocks.tx.oauthRefreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", revoked: null } })
    );
    expect(mocks.tx.oauthAccessToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", revoked: null } })
    );
    // After the commit: the deleted grant loses its relationships and is audited by the system.
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([
      expect.objectContaining({ id: "grant-1" }),
    ]);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system", organizationId: "org-1", action: "deleted" })
    );
  });

  test("logs a failure instead of failing the completed reset", async () => {
    const boom = new Error("db down");
    mocks.tx.oauthRefreshToken.updateMany.mockRejectedValueOnce(boom);

    await expect(revokeOAuthGrantsAfterPasswordReset("user-1")).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", err: expect.anything() }),
      "Failed to revoke OAuth grants after password reset"
    );
  });
});
