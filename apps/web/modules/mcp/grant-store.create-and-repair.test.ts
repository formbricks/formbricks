import { CLIENT_ID, GRANT_ID, USER_ID, newTx, row, stored } from "./__mocks__/grant-store-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  reconcileMcpGrantRelationships,
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { queueAuthzedOutboxEvents } from "@/lib/authzed/outbox-repository";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import {
  prepareMcpGrantAudits,
  queueMcpClientRevocationAudit,
  queueMcpGrantAudit,
  queueMcpGrantAudits,
} from "./grant-audit";
import {
  createMcpGrantIfMissing,
  deleteMcpGrants,
  lockUserForMcpGrantWrite,
  lockUserForMcpRevocation,
  projectMcpGrants,
  removeDeletedMcpGrants,
  repairMcpGrantsAfterFailedSave,
} from "./grant-store";

describe("createMcpGrantIfMissing", () => {
  test("returns the grant it created, read in the caller's transaction", async () => {
    const tx = newTx();
    tx.mcpGrant.createMany.mockResolvedValue({ count: 1 });
    tx.mcpGrant.findUniqueOrThrow.mockResolvedValue(row() as never);

    await expect(
      createMcpGrantIfMissing(tx, { userId: USER_ID, clientId: CLIENT_ID, permissions: { surveys: "read" } })
    ).resolves.toEqual(stored());
    expect(tx.mcpGrant.createMany).toHaveBeenCalledWith({
      data: [{ userId: USER_ID, clientId: CLIENT_ID, access: "all", permissions: { surveys: "read" } }],
      skipDuplicates: true,
    });
  });

  test("returns null and reads nothing when the connection already had a grant", async () => {
    const tx = newTx();
    tx.mcpGrant.createMany.mockResolvedValue({ count: 0 });

    await expect(
      createMcpGrantIfMissing(tx, { userId: USER_ID, clientId: CLIENT_ID, permissions: {} })
    ).resolves.toBeNull();
    expect(tx.mcpGrant.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});

describe("user row locks", () => {
  test("a grant write takes the row FOR KEY SHARE, and a revocation FOR UPDATE", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([{ "?column?": 1 }] as never);

    await lockUserForMcpGrantWrite(tx, USER_ID);
    await lockUserForMcpRevocation(tx, USER_ID);

    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining([expect.stringContaining("FOR KEY SHARE")]),
      USER_ID
    );
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([expect.stringContaining("FOR UPDATE")]),
      USER_ID
    );
  });
});

describe("deleteMcpGrants", () => {
  test("deletes nothing when the user has no grant", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([] as never);

    await expect(deleteMcpGrants(tx, { userId: USER_ID })).resolves.toEqual([]);
    expect(tx.mcpGrant.deleteMany).not.toHaveBeenCalled();
  });

  test("locks the rows in id order, deletes them, and makes no SpiceDB call", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([{ id: GRANT_ID }] as never);
    tx.mcpGrant.findMany.mockResolvedValue([row({ access: "workspaces", workspaces: ["ws-1"] })] as never);

    const deleted = await deleteMcpGrants(tx, { userId: USER_ID, clientId: CLIENT_ID });

    const [sql, ...values] = tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join("?")).toMatch(/ORDER BY "id"\s+FOR UPDATE/);
    expect(values).toEqual([USER_ID, CLIENT_ID, CLIENT_ID]);
    expect(tx.mcpGrant.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [GRANT_ID] } } });
    expect(deleted).toEqual([stored({ access: "workspaces", workspaceIds: ["ws-1"] })]);
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
  });

  test("takes every grant of the user without a client", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([] as never);

    await deleteMcpGrants(tx, { userId: USER_ID });

    expect((tx.$queryRaw.mock.calls[0] as unknown[]).slice(1)).toEqual([USER_ID, null, null]);
  });
});

describe("removeDeletedMcpGrants", () => {
  beforeEach(() => {
    vi.mocked(removeDeletedMcpGrantRelationships).mockReset();
  });

  test("does nothing for no grants", async () => {
    await removeDeletedMcpGrants([]);
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("removes the relationships after the commit, and never throws", async () => {
    const grant = stored({ access: "workspaces", workspaceIds: ["ws-1"] });
    vi.mocked(removeDeletedMcpGrantRelationships).mockRejectedValue(new Error("boom"));

    await expect(removeDeletedMcpGrants([grant])).resolves.toBeUndefined();
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([grant]);
  });
});

describe("projectMcpGrants", () => {
  beforeEach(() => {
    vi.mocked(reconcileMcpGrantRelationships).mockReset();
  });

  test("does nothing for no grants", async () => {
    await projectMcpGrants([]);
    expect(reconcileMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("never throws after commit, even when the projection does", async () => {
    vi.mocked(reconcileMcpGrantRelationships).mockRejectedValue(new Error("boom"));

    await expect(projectMcpGrants([GRANT_ID])).resolves.toBeUndefined();
    expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: [GRANT_ID] });
  });
});

describe("repairMcpGrantsAfterFailedSave", () => {
  beforeEach(() => {
    vi.mocked(reconcileMcpGrantRelationships)
      .mockReset()
      .mockResolvedValue({ passes: 1, status: "projected" });
    vi.mocked(queueAuthzedOutboxEvents).mockReset().mockResolvedValue(undefined);
    vi.mocked(logger.error).mockClear();
  });

  // The save's own outbox event rolled back with it: the repair is queued in a write of its own, first.
  test("queues an outbox event per grant, then reconciles now", async () => {
    await repairMcpGrantsAfterFailedSave([GRANT_ID]);

    expect(queueAuthzedOutboxEvents).toHaveBeenCalledWith("mcp_grant", [GRANT_ID]);
    expect(vi.mocked(queueAuthzedOutboxEvents).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(reconcileMcpGrantRelationships).mock.invocationCallOrder[0]
    );
    expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: [GRANT_ID] });
  });

  test("still reconciles, and logs the fault, when queueing fails; never throws", async () => {
    vi.mocked(queueAuthzedOutboxEvents).mockRejectedValue(new Error("db down for a@b.c"));

    await expect(repairMcpGrantsAfterFailedSave([GRANT_ID])).resolves.toBeUndefined();

    expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: [GRANT_ID] });
    expect(logger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ errName: "Error" }), grants: 1 },
      "Queueing the repair of MCP grants after a failed save failed"
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("a@b.c");
  });

  test("does nothing for no grants", async () => {
    await repairMcpGrantsAfterFailedSave([]);

    expect(queueAuthzedOutboxEvents).not.toHaveBeenCalled();
    expect(reconcileMcpGrantRelationships).not.toHaveBeenCalled();
  });
});

describe("prepareMcpGrantAudits", () => {
  test("files each change under every organization the grant reaches before or after", async () => {
    const db = newTx();
    db.membership.findMany.mockResolvedValue([
      { userId: USER_ID, organizationId: "org-b" },
      { userId: "someone-else", organizationId: "org-z" },
    ] as never);
    db.workspace.findMany.mockResolvedValue([{ id: "ws-1", organizationId: "org-c" }] as never);

    const records = await prepareMcpGrantAudits(db, [
      {
        action: "updated",
        before: stored({ access: "all" }),
        after: stored({ access: "workspaces", workspaceIds: ["ws-1", "ws-unknown"] }),
      },
      {
        action: "deleted",
        before: stored({ access: "organizations", organizationIds: ["org-a", "org-b"] }),
        after: null,
      },
    ]);

    expect(records.map(({ organizationIds }) => organizationIds)).toEqual([
      ["org-b", "org-c"],
      ["org-a", "org-b"],
    ]);
    // An unknown (deleted) workspace has no organization to file it under.
    expect(records[0].workspaceOrganizationIds).toEqual({ "ws-1": "org-c" });
  });

  test("reads nothing when no grant needs a lookup", async () => {
    const db = newTx();

    const records = await prepareMcpGrantAudits(db, [
      {
        action: "created",
        before: null,
        after: stored({ access: "organizations", organizationIds: ["org-1"] }),
      },
    ]);

    expect(records[0].organizationIds).toEqual(["org-1"]);
    expect(db.membership.findMany).not.toHaveBeenCalled();
    expect(db.workspace.findMany).not.toHaveBeenCalled();
  });
});

describe("queueMcpClientRevocationAudit", () => {
  const ENDED = { consentsDeleted: 1, refreshTokensRevoked: 2, accessTokensRevoked: 0 };

  beforeEach(() => {
    vi.mocked(queueAuditEventBackground).mockReset().mockResolvedValue(undefined);
  });

  test("audits the client and what was ended, once per organization the user belongs to", async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: "org-1" },
      { organizationId: "org-2" },
    ] as never);

    await queueMcpClientRevocationAudit({ actorUserId: USER_ID, clientId: CLIENT_ID, ended: ENDED });

    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { organizationId: true },
    });
    expect(vi.mocked(queueAuditEventBackground).mock.calls.map(([event]) => event)).toEqual(
      ["org-1", "org-2"].map((organizationId) => ({
        action: "deleted",
        targetType: "mcpGrant",
        targetId: CLIENT_ID,
        userId: USER_ID,
        userType: "user",
        organizationId,
        status: "success",
        oldObject: { clientId: CLIENT_ID, grant: null, ended: ENDED },
        newObject: null,
      }))
    );
  });

  test("keeps filing the other organizations' entries when one fails", async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: "org-1" },
      { organizationId: "org-2" },
    ] as never);
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("queue down"));

    await queueMcpClientRevocationAudit({ actorUserId: USER_ID, clientId: CLIENT_ID, ended: ENDED });

    expect(vi.mocked(queueAuditEventBackground).mock.calls.map(([event]) => event.organizationId)).toEqual([
      "org-1",
      "org-2",
    ]);
  });

  test("files one entry without an organization for a user in none, and never throws", async () => {
    prisma.membership.findMany.mockResolvedValue([] as never);
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("queue down"));

    await expect(
      queueMcpClientRevocationAudit({ actorUserId: USER_ID, clientId: CLIENT_ID, ended: ENDED })
    ).resolves.toBeUndefined();
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "unknown", targetId: CLIENT_ID })
    );
  });
});

describe("queueMcpGrantAudits", () => {
  beforeEach(() => {
    vi.mocked(queueAuditEventBackground).mockReset().mockResolvedValue(undefined);
    vi.mocked(logger.error).mockClear();
  });

  test("writes one entry per organization, and keeps going when one fails", async () => {
    vi.mocked(queueAuditEventBackground).mockRejectedValueOnce(new Error("queue down"));

    await queueMcpGrantAudits({ userId: USER_ID, userType: "user" }, [
      {
        action: "updated",
        before: stored(),
        after: stored(),
        organizationIds: ["org-a", "org-b"],
        workspaceOrganizationIds: {},
      },
    ]);

    expect(vi.mocked(queueAuditEventBackground).mock.calls.map(([event]) => event.organizationId)).toEqual([
      "org-a",
      "org-b",
    ]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ grantId: GRANT_ID, action: "updated" }),
      "Failed to queue MCP grant audit event"
    );
  });

  test("files a grant that reaches no organization without one, and skips an empty change", async () => {
    await queueMcpGrantAudits({ userId: USER_ID, userType: "user" }, [
      { action: "deleted", before: stored(), after: null, organizationIds: [], workspaceOrganizationIds: {} },
      {
        action: "deleted",
        before: null,
        after: null,
        organizationIds: ["org-a"],
        workspaceOrganizationIds: {},
      },
    ]);

    expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "unknown",
        newObject: expect.objectContaining({
          after: null,
          before: expect.objectContaining({ access: "all" }),
        }),
      })
    );
  });
});

describe("queueMcpGrantAudits, per organization", () => {
  beforeEach(() => {
    vi.mocked(queueAuditEventBackground).mockReset().mockResolvedValue(undefined);
  });

  const snapshotsFiledUnder = (organizationId: string) =>
    vi
      .mocked(queueAuditEventBackground)
      .mock.calls.find(([event]) => event.organizationId === organizationId)?.[0].newObject as {
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    };

  test("an entry carries only the workspaces of the organization it is filed under", async () => {
    await queueMcpGrantAudits({ userId: USER_ID, userType: "system" }, [
      {
        action: "deleted",
        before: stored({ access: "workspaces", workspaceIds: ["ws-a1", "ws-a2", "ws-b1"] }),
        after: null,
        organizationIds: ["org-a", "org-b"],
        workspaceOrganizationIds: { "ws-a1": "org-a", "ws-a2": "org-a", "ws-b1": "org-b" },
      },
    ]);

    expect(snapshotsFiledUnder("org-a").before).toMatchObject({ workspaceIds: ["ws-a1", "ws-a2"] });
    expect(snapshotsFiledUnder("org-b").before).toMatchObject({ workspaceIds: ["ws-b1"] });
  });

  test("an entry carries only its own organization of Only selected organizations, before and after", async () => {
    await queueMcpGrantAudits({ userId: USER_ID, userType: "user" }, [
      {
        action: "updated",
        before: stored({ access: "organizations", organizationIds: ["org-a", "org-b"] }),
        after: stored({ access: "all" }),
        organizationIds: ["org-a", "org-b"],
        workspaceOrganizationIds: {},
      },
    ]);

    expect(snapshotsFiledUnder("org-a")).toMatchObject({
      before: { organizationIds: ["org-a"] },
      after: { access: "all" },
    });
    expect(snapshotsFiledUnder("org-b")).toMatchObject({ before: { organizationIds: ["org-b"] } });
  });
});

describe("queueMcpGrantAudit", () => {
  test("never throws when preparing the audit fails", async () => {
    vi.mocked(logger.error).mockClear();
    prisma.membership.findMany.mockRejectedValue(new Error("db down"));

    await expect(
      queueMcpGrantAudit({ action: "created", actorUserId: USER_ID, before: null, after: stored() })
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ grantId: GRANT_ID, action: "created" }),
      "Failed to queue MCP grant audit event"
    );
  });
});
