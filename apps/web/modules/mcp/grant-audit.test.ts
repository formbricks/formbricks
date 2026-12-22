import { CLIENT_ID, GRANT_ID, USER_ID, newTx, stored } from "./__mocks__/grant-store-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import {
  prepareMcpGrantAudits,
  queueMcpClientRevocationAudit,
  queueMcpGrantAudit,
  queueMcpGrantAudits,
} from "./grant-audit";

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
