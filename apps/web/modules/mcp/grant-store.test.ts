import { CLIENT_ID, GRANT_ID, USER_ID, newTx, row, stored } from "./__mocks__/grant-store-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { deleteMcpGrantRelationshipsBeforeCommit } from "@/lib/authzed/mcp-grant";
import { resolveMcpGrantSelection } from "./access-options";
import {
  applyMcpGrantNarrowing,
  getMcpGrant,
  lockMcpGrant,
  narrowMcpGrantAccess,
  resolveMcpGrantNarrowing,
  shareLockMcpGrant,
  writeMcpGrant,
} from "./grant-store";

describe("getMcpGrant", () => {
  test("returns null for a connection without a grant", async () => {
    prisma.mcpGrant.findUnique.mockResolvedValue(null);

    await expect(getMcpGrant(USER_ID, CLIENT_ID)).resolves.toBeNull();
    expect(prisma.mcpGrant.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId_clientId: { userId: USER_ID, clientId: CLIENT_ID } } })
    );
  });

  test("drops stored permissions that are unknown or at a level the permission doesn't offer", async () => {
    prisma.mcpGrant.findUnique.mockResolvedValue(
      row({
        access: "workspaces",
        permissions: { surveys: "write", unknownPermission: "read", workflowRuns: "write" },
        workspaces: ["ws-1"],
      }) as never
    );

    await expect(getMcpGrant(USER_ID, CLIENT_ID)).resolves.toEqual({
      id: GRANT_ID,
      userId: USER_ID,
      clientId: CLIENT_ID,
      permissions: { surveys: "write" },
      access: "workspaces",
      workspaceIds: ["ws-1"],
    });
  });
});

describe("shareLockMcpGrant", () => {
  test("locks the user's grant to the client FOR SHARE and says whether there is one", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValueOnce([{ id: GRANT_ID }] as never).mockResolvedValueOnce([] as never);

    await expect(shareLockMcpGrant(tx, { userId: USER_ID, clientId: CLIENT_ID })).resolves.toBe(true);
    await expect(shareLockMcpGrant(tx, { userId: USER_ID, clientId: CLIENT_ID })).resolves.toBe(false);
    const [sql, ...values] = tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join("?")).toMatch(/FROM "McpGrant".*FOR SHARE/s);
    expect(values).toEqual([USER_ID, CLIENT_ID]);
  });
});

describe("lockMcpGrant", () => {
  test("locks the grant row FOR UPDATE before reading it", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([{ id: GRANT_ID }] as never);
    tx.mcpGrant.findUniqueOrThrow.mockResolvedValue(
      row({ access: "organizations", organizations: ["org-1"] }) as never
    );

    await expect(lockMcpGrant(tx, { userId: USER_ID, clientId: CLIENT_ID })).resolves.toEqual(
      stored({ access: "organizations", organizationIds: ["org-1"] })
    );
    const [sql, ...values] = tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join("?")).toMatch(/FOR UPDATE/);
    expect(values).toEqual([USER_ID, CLIENT_ID]);
    expect(tx.mcpGrant.findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: GRANT_ID } })
    );
  });

  test("returns null without a grant, and reads nothing else", async () => {
    const tx = newTx();
    tx.$queryRaw.mockResolvedValue([] as never);

    await expect(lockMcpGrant(tx, { userId: USER_ID, clientId: CLIENT_ID })).resolves.toBeNull();
    expect(tx.mcpGrant.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});

describe("narrowMcpGrantAccess", () => {
  beforeEach(() => {
    vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockReset().mockResolvedValue(undefined);
    vi.mocked(resolveMcpGrantSelection).mockReset();
  });

  // The consent hook resolves first and applies only once nothing can refuse the save (oauth-grant-revocation).
  test("resolving alone calls no SpiceDB, and applying deletes only for a grant that exists", async () => {
    const tx = newTx();
    const access = { access: "workspaces" as const, workspaceIds: ["ws-1"] };
    vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access });

    await resolveMcpGrantNarrowing(tx, {
      userId: USER_ID,
      before: stored({ access: "all" }),
      access,
      readableWorkspaceIds: new Set(["ws-1"]),
    });
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();

    await applyMcpGrantNarrowing(null, access);
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
    const before = stored({ access: "all" });
    await applyMcpGrantNarrowing(before, access);
    expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledWith(before, access);
  });

  test("deletes what the resolved access takes away before the save commits", async () => {
    const tx = newTx();
    const before = stored({ access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] });
    vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
      status: "ok",
      access: { access: "workspaces", workspaceIds: ["ws-1"] },
    });

    await expect(
      narrowMcpGrantAccess(tx, {
        userId: USER_ID,
        before,
        access: { access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] },
        readableWorkspaceIds: new Set(["ws-1"]),
      })
    ).resolves.toEqual({ status: "ok", access: { access: "workspaces", workspaceIds: ["ws-1"] } });
    // The workspaces SpiceDB lets the user read come from the caller, read before it took the lock.
    expect(resolveMcpGrantSelection).toHaveBeenCalledWith(
      tx,
      USER_ID,
      { access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] },
      before,
      new Set(["ws-1"])
    );
    expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledWith(before, {
      access: "workspaces",
      workspaceIds: ["ws-1"],
    });
  });

  test("touches SpiceDB for neither a refused selection nor a new grant", async () => {
    const tx = newTx();
    vi.mocked(resolveMcpGrantSelection).mockResolvedValueOnce({
      status: "unavailable",
      field: "workspaceIds",
    });

    await expect(
      narrowMcpGrantAccess(tx, {
        userId: USER_ID,
        before: stored({ access: "workspaces", workspaceIds: ["ws-1"] }),
        access: { access: "workspaces", workspaceIds: ["ws-foreign"] },
        readableWorkspaceIds: new Set(),
      })
    ).resolves.toEqual({ status: "unavailable", field: "workspaceIds" });

    vi.mocked(resolveMcpGrantSelection).mockResolvedValueOnce({ status: "ok", access: { access: "all" } });
    await narrowMcpGrantAccess(tx, {
      userId: USER_ID,
      before: null,
      access: { access: "all" },
      readableWorkspaceIds: new Set(),
    });

    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
  });

  test("fails the save when SpiceDB can't drop what the narrowing takes away", async () => {
    const tx = newTx();
    vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
    const outage = new Error("spicedb down");
    vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(outage);

    await expect(
      narrowMcpGrantAccess(tx, {
        userId: USER_ID,
        before: stored({ access: "workspaces", workspaceIds: ["ws-1"] }),
        access: { access: "all" },
        readableWorkspaceIds: new Set(),
      })
    ).rejects.toBe(outage);
  });
});

describe("writeMcpGrant", () => {
  test("creates a new grant with All access when the request names no access", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row() as never);

    const result = await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: null,
      permissions: { surveys: "read" },
    });

    expect(result).toEqual({ before: null, after: stored() });
    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { userId: USER_ID, clientId: CLIENT_ID, access: "all", permissions: { surveys: "read" } },
      })
    );
    expect(tx.mcpGrantWorkspace.createMany).not.toHaveBeenCalled();
  });

  test("keeps an existing grant's access when the request names none, and doesn't rewrite the column", async () => {
    const tx = newTx();
    const before = stored({ access: "workspaces", workspaceIds: ["ws-1"] });
    tx.mcpGrant.upsert.mockResolvedValue(
      row({ access: "workspaces", workspaces: ["ws-1"], permissions: { surveys: "write" } }) as never
    );

    const result = await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before,
      permissions: { surveys: "write" },
    });

    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { permissions: { surveys: "write" } } })
    );
    expect(result.before).toBe(before);
    expect(result.after).toMatchObject({
      access: "workspaces",
      workspaceIds: ["ws-1"],
      permissions: { surveys: "write" },
    });
    expect(tx.mcpGrantWorkspace.deleteMany).not.toHaveBeenCalled();
  });

  test("replaces the selection rows with the access given, and writes the mode only when it changes", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row({ access: "workspaces" }) as never);

    const { after } = await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: stored({ access: "organizations", organizationIds: ["org-1"] }),
      permissions: { surveys: "read" },
      access: { access: "workspaces", workspaceIds: ["ws-mine"] },
    });

    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { permissions: { surveys: "read" }, access: "workspaces" } })
    );
    // Every organization row goes (the other kind), every workspace row not picked goes.
    expect(tx.mcpGrantOrganization.deleteMany).toHaveBeenCalledWith({
      where: { grantId: GRANT_ID, organizationId: { notIn: [] } },
    });
    expect(tx.mcpGrantWorkspace.deleteMany).toHaveBeenCalledWith({
      where: { grantId: GRANT_ID, workspaceId: { notIn: ["ws-mine"] } },
    });
    expect(tx.mcpGrantWorkspace.createMany).toHaveBeenCalledWith({
      data: [{ grantId: GRANT_ID, workspaceId: "ws-mine" }],
      skipDuplicates: true,
    });
    expect(tx.mcpGrantOrganization.createMany).not.toHaveBeenCalled();
    expect(after).toMatchObject({ access: "workspaces", workspaceIds: ["ws-mine"] });
  });

  test("inserts the organizations of Only selected organizations", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row({ access: "organizations" }) as never);

    await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: null,
      permissions: {},
      access: { access: "organizations", organizationIds: ["org-mine"] },
    });

    expect(tx.mcpGrantOrganization.createMany).toHaveBeenCalledWith({
      data: [{ grantId: GRANT_ID, organizationId: "org-mine" }],
      skipDuplicates: true,
    });
  });

  test("a switch to All access clears both selections and inserts none", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row({ access: "all" }) as never);

    await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: stored({ access: "workspaces", workspaceIds: ["ws-1"] }),
      permissions: {},
      access: { access: "all" },
    });

    expect(tx.mcpGrantWorkspace.deleteMany).toHaveBeenCalledWith({
      where: { grantId: GRANT_ID, workspaceId: { notIn: [] } },
    });
    expect(tx.mcpGrantWorkspace.createMany).not.toHaveBeenCalled();
    expect(tx.mcpGrantOrganization.createMany).not.toHaveBeenCalled();
  });

  // ADR 0042: Contact directories belong to the whole organization, so a grant that selects workspaces
  // never stores them, whatever the request asked for.
  test("drops Contact directories from a grant switched to selected workspaces", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row({ access: "workspaces" }) as never);

    await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: stored(),
      permissions: { contactDirectories: "read", surveys: "read" },
      access: { access: "workspaces", workspaceIds: ["ws-mine"] },
    });

    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { permissions: { surveys: "read" }, access: "workspaces" } })
    );
  });

  test("drops Contact directories from a workspaces grant whose access the request keeps", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row({ access: "workspaces", workspaces: ["ws-1"] }) as never);

    await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: stored({ access: "workspaces", workspaceIds: ["ws-1"] }),
      permissions: { contactDirectories: "read" },
    });

    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { permissions: {} } }));
  });

  test("keeps Contact directories on an All access grant", async () => {
    const tx = newTx();
    tx.mcpGrant.upsert.mockResolvedValue(row() as never);

    await writeMcpGrant(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before: null,
      permissions: { contactDirectories: "read" },
    });

    expect(tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ access: "all", permissions: { contactDirectories: "read" } }),
      })
    );
  });
});
