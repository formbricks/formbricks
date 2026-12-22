import { CLIENT_ID, GRANT_ID, USER_ID, newTx, row, stored } from "./__mocks__/grant-store-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  reconcileMcpGrantRelationships,
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { queueAuthzedOutboxEvents } from "@/lib/authzed/outbox-repository";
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
