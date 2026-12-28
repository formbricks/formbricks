import {
  CURRENT_USER_ID,
  GRANT_AUDITS,
  ORG_ID,
  TARGET_USER_ID,
  TX,
  membership,
  mocks,
  roles,
  setRole,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS } from "@/lib/authzed/mcp-grant-timeouts";
import { LastActiveOwnerError } from "@/modules/organization/settings/teams/lib/owner-guard";

describe("PATCH /api/internal/members/{userId}", () => {
  describe("the last-owner guard", () => {
    test("refuses to demote the last owner of the organization with 409, and writes nothing", async () => {
      mocks.runOwnerGuardedTransaction.mockRejectedValue(new LastActiveOwnerError());
      const response = await setRole("member");

      expect(response.status).toBe(409);
      expect((await response.json()).detail).toBe("You cannot demote the last owner of the organization");
      expect(mocks.updateMembershipInTransaction).not.toHaveBeenCalled();
      expect(mocks.projectMembershipRoleChange).not.toHaveBeenCalled();
      expect(mocks.finishRevokedMcpGrants).not.toHaveBeenCalled();
    });

    test("demotes an owner under the owners' lock, then the user's row, in one transaction", async () => {
      mocks.runOwnerGuardedTransaction.mockImplementation(
        async (_orgId: string, _userId: string | null, callback: (tx: unknown) => unknown) => {
          const result = await callback(TX);
          // Still inside the transaction: the ended grants wait for the commit.
          expect(mocks.finishRevokedMcpGrants).not.toHaveBeenCalled();
          return result;
        }
      );
      const response = await setRole("member");

      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({
        userId: TARGET_USER_ID,
        organizationId: ORG_ID,
        role: "member",
      });
      // The guard is told who may leave the owners, so it counts without them before the change runs.
      // Ending the user's MCP grants can wait on a reconciling pass, so the transaction gets its timeout.
      expect(mocks.runOwnerGuardedTransaction).toHaveBeenCalledWith(
        ORG_ID,
        TARGET_USER_ID,
        expect.any(Function),
        {
          timeout: MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS,
        }
      );
      expect(mocks.lockUserActiveState).toHaveBeenCalledWith(TX, TARGET_USER_ID);
      expect(mocks.lockUserActiveState.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.updateMembershipInTransaction.mock.invocationCallOrder[0]
      );
      expect(mocks.updateMembershipInTransaction).toHaveBeenCalledWith(TX, TARGET_USER_ID, ORG_ID, {
        role: "member",
      });
      expect(mocks.updateMembership).not.toHaveBeenCalled();
      // The grants it ended are audited once the transaction commits, with the caller as the actor.
      expect(mocks.finishRevokedMcpGrants).toHaveBeenCalledWith(GRANT_AUDITS, {
        actorUserId: CURRENT_USER_ID,
      });
    });

    test("projects the demotion to SpiceDB after the commit, before the ended grants are finished", async () => {
      let committed = false;
      mocks.runOwnerGuardedTransaction.mockImplementation(
        async (_orgId: string, _userId: string | null, callback: (tx: unknown) => unknown) => {
          const result = await callback(TX);
          committed = true;
          return result;
        }
      );
      mocks.projectMembershipRoleChange.mockImplementation(() =>
        Promise.try(() => {
          expect(committed).toBe(true);
          expect(mocks.finishRevokedMcpGrants).not.toHaveBeenCalled();
        })
      );

      expect((await setRole("member")).status).toBe(200);
      expect(mocks.projectMembershipRoleChange).toHaveBeenCalledTimes(1);
      expect(mocks.projectMembershipRoleChange).toHaveBeenCalledWith(ORG_ID, TARGET_USER_ID, ["team-1"]);
    });

    test("audits only the grants of the attempt that committed when the guard retries the demotion", async () => {
      const firstAttempt = [{ grantId: "grant-first-attempt" }];
      const committedAttempt = [{ grantId: "grant-committed" }];
      mocks.updateMembershipInTransaction
        .mockResolvedValueOnce({
          membership: membership(TARGET_USER_ID, "member"),
          grantAudits: firstAttempt,
          affectedTeamIds: [],
        })
        .mockResolvedValueOnce({
          membership: membership(TARGET_USER_ID, "member"),
          grantAudits: committedAttempt,
          affectedTeamIds: [],
        });
      // The guard aborts the first attempt (a serialization conflict) and runs the change again.
      mocks.runOwnerGuardedTransaction.mockImplementation(
        async (_orgId: string, _userId: string | null, callback: (tx: unknown) => unknown) => {
          await callback(TX);
          return callback(TX);
        }
      );

      expect((await setRole("member")).status).toBe(200);
      expect(mocks.finishRevokedMcpGrants).toHaveBeenCalledTimes(1);
      expect(mocks.finishRevokedMcpGrants).toHaveBeenCalledWith(committedAttempt, {
        actorUserId: CURRENT_USER_ID,
      });
    });

    // The lookup before the lock may be stale: the member it saw can have been made an owner, and every
    // other owner taken out, before this change commits (ENG-2177). So the guard reads the role itself.
    test("decides under the owners' lock whether changing a non-owner's role takes an owner out", async () => {
      roles({ caller: "owner", target: "member" });

      expect((await setRole("manager")).status).toBe(200);
      expect(mocks.runOwnerGuardedTransaction).toHaveBeenCalledWith(
        ORG_ID,
        TARGET_USER_ID,
        expect.any(Function),
        { timeout: MCP_GRANT_REVOKE_TRANSACTION_TIMEOUT_MS }
      );
      expect(mocks.updateMembershipInTransaction).toHaveBeenCalledWith(TX, TARGET_USER_ID, ORG_ID, {
        role: "manager",
      });
      expect(mocks.updateMembership).not.toHaveBeenCalled();
      // The caller is the actor of any MCP grant the change ends.
      expect(mocks.finishRevokedMcpGrants).toHaveBeenCalledWith(GRANT_AUDITS, {
        actorUserId: CURRENT_USER_ID,
      });
    });

    test("refuses with 409 when the member the lookup saw has since become the last owner", async () => {
      roles({ caller: "owner", target: "member" });
      mocks.runOwnerGuardedTransaction.mockRejectedValue(new LastActiveOwnerError());
      const response = await setRole("member");

      expect(response.status).toBe(409);
      expect((await response.json()).detail).toBe("You cannot demote the last owner of the organization");
      expect(mocks.updateMembership).not.toHaveBeenCalled();
    });

    test("refuses a manager whose target became an owner after the lookup, and writes nothing", async () => {
      roles({ caller: "manager", target: "member" });
      mocks.queryRaw.mockResolvedValue([{ role: "owner" }]);
      const response = await setRole("member");

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("Only owners can change the role of an owner");
      expect(mocks.updateMembershipInTransaction).not.toHaveBeenCalled();
      expect(mocks.projectMembershipRoleChange).not.toHaveBeenCalled();
    });

    test("lets a manager change a member the locked read still finds a non-owner", async () => {
      roles({ caller: "manager", target: "member" });

      expect((await setRole("member")).status).toBe(200);
      expect(mocks.queryRaw).toHaveBeenCalledOnce();
      expect(mocks.updateMembershipInTransaction).toHaveBeenCalledOnce();
    });

    test("doesn't re-read the role under the lock for an owner, whom the rule doesn't limit", async () => {
      roles({ caller: "owner", target: "member" });

      expect((await setRole("manager")).status).toBe(200);
      expect(mocks.queryRaw).not.toHaveBeenCalled();
    });

    test("makes a member an owner without counting owners", async () => {
      roles({ caller: "owner", target: "member" });

      expect((await setRole("owner")).status).toBe(200);
      expect(mocks.runOwnerGuardedTransaction).not.toHaveBeenCalled();
      expect(mocks.updateMembership).toHaveBeenCalledWith(
        TARGET_USER_ID,
        ORG_ID,
        { role: "owner" },
        CURRENT_USER_ID
      );
    });

    test("keeps an owner's role unchanged without counting owners", async () => {
      expect((await setRole("owner")).status).toBe(200);
      expect(mocks.runOwnerGuardedTransaction).not.toHaveBeenCalled();
    });

    test("refuses a manager demoting an owner before the owner count is read", async () => {
      roles({ caller: "manager", target: "owner" });
      const response = await setRole("member");

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toBe("Only owners can change the role of an owner");
      expect(mocks.runOwnerGuardedTransaction).not.toHaveBeenCalled();
      expect(mocks.updateMembership).not.toHaveBeenCalled();
    });
  });
});
