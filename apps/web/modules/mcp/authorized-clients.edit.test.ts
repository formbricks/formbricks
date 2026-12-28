import { CLIENT_ID, USER_ID, at } from "./__mocks__/authorized-clients-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { readConsentedScopes } from "@/modules/auth/lib/oauth-consent-rows";
import { readMcpGrantReadableWorkspaceIds } from "./access-options";
import { editMcpGrant } from "./authorized-clients";
import { prepareMcpGrantAudits } from "./grant-audit";
import {
  type TStoredMcpGrant,
  lockMcpGrant,
  narrowMcpGrantAccess,
  projectMcpGrants,
  repairMcpGrantsAfterFailedSave,
  writeMcpGrant,
} from "./grant-store";

const stored = (overrides: Partial<TStoredMcpGrant> = {}): TStoredMcpGrant =>
  ({
    id: "grant-1",
    userId: USER_ID,
    clientId: CLIENT_ID,
    permissions: { surveys: "read" },
    access: "all",
    ...overrides,
  }) as TStoredMcpGrant;

describe("editMcpGrant", () => {
  const OPENED_AT = at("2026-06-01T10:00:00.123Z");
  const tx = { oauthClient: { findUnique: vi.fn() }, mcpGrant: { findUniqueOrThrow: vi.fn() } };
  const steps: string[] = [];

  beforeEach(() => {
    vi.mocked(readConsentedScopes).mockReset().mockResolvedValue(["surveys:write"]);
    vi.mocked(lockMcpGrant).mockReset().mockResolvedValue(stored());
    vi.mocked(narrowMcpGrantAccess).mockReset();
    vi.mocked(writeMcpGrant).mockReset();
    vi.mocked(projectMcpGrants).mockReset().mockResolvedValue(undefined);
    vi.mocked(readMcpGrantReadableWorkspaceIds)
      .mockReset()
      .mockResolvedValue(new Set(["ws-1"]));
    tx.oauthClient.findUnique.mockReset().mockResolvedValue({ scopes: ["surveys:read"], skipConsent: false });
    tx.mcpGrant.findUniqueOrThrow.mockReset().mockResolvedValue({ updatedAt: OPENED_AT });
    // The callback, then the commit, as a step of its own: what runs after it ran after the commit.
    steps.length = 0;
    prisma.$transaction.mockImplementation((async (callback: (client: unknown) => unknown) => {
      const result = await callback(tx);
      steps.push("commit");
      return result;
    }) as never);
  });

  // Another tab or session saved the grant after Edit opened it: this save would undo that change unseen.
  test("is changed, and writes nothing, when the grant was saved since Edit opened it", async () => {
    const savedSince = at("2026-06-01T10:00:00.124Z");
    tx.mcpGrant.findUniqueOrThrow.mockResolvedValue({ updatedAt: savedSince });

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: {
          permissions: { surveys: "read" },
          access: { access: "workspaces", workspaceIds: ["ws-1"] },
        },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "changed", currentUpdatedAt: savedSince });
    expect(tx.mcpGrant.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      select: { updatedAt: true },
    });
    expect(readConsentedScopes).not.toHaveBeenCalled();
    expect(narrowMcpGrantAccess).not.toHaveBeenCalled();
    expect(writeMcpGrant).not.toHaveBeenCalled();
  });

  test("locks the grant, narrows the access, saves within the cap and projects after the commit", async () => {
    const before = stored({ access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] });
    const after = stored({ permissions: { surveys: "write" }, access: "workspaces", workspaceIds: ["ws-1"] });
    vi.mocked(lockMcpGrant).mockResolvedValue(before);
    vi.mocked(narrowMcpGrantAccess).mockResolvedValue({
      status: "ok",
      access: { access: "workspaces", workspaceIds: ["ws-1"] },
    });
    vi.mocked(writeMcpGrant).mockResolvedValue({ before, after });
    vi.mocked(projectMcpGrants).mockImplementation(() => {
      steps.push("project");
      return Promise.resolve();
    });

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: {
          permissions: { surveys: "write" },
          access: { access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] },
        },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({
      status: "saved",
      before,
      after,
      audits: [{ action: "updated", before, after, organizationIds: [] }],
    });
    // Audited from what the transaction read, so the entries name the organizations as the edit left them.
    expect(prepareMcpGrantAudits).toHaveBeenCalledWith(tx, [{ action: "updated", before, after }]);
    expect(lockMcpGrant).toHaveBeenCalledWith(tx, { userId: USER_ID, clientId: CLIENT_ID });
    expect(readConsentedScopes).toHaveBeenCalledWith(tx, USER_ID, CLIENT_ID);
    expect(narrowMcpGrantAccess).toHaveBeenCalledWith(tx, {
      userId: USER_ID,
      before,
      access: { access: "workspaces", workspaceIds: ["ws-1", "ws-lost"] },
      readableWorkspaceIds: new Set(["ws-1"]),
    });
    // SpiceDB is asked which workspaces the user can read before the grant row is locked, never under it.
    expect(readMcpGrantReadableWorkspaceIds).toHaveBeenCalledWith(USER_ID, {
      access: "workspaces",
      workspaceIds: ["ws-1", "ws-lost"],
    });
    expect(vi.mocked(readMcpGrantReadableWorkspaceIds).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
    );
    // The resolved access is saved, without what the user lost.
    expect(writeMcpGrant).toHaveBeenCalledWith(tx, {
      userId: USER_ID,
      clientId: CLIENT_ID,
      before,
      permissions: { surveys: "write" },
      access: { access: "workspaces", workspaceIds: ["ws-1"] },
    });
    // The reconciler can hold the grant row for 30 s; the save allows for that, then 15 s of its own.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 45_000 });
    expect(projectMcpGrants).toHaveBeenCalledWith(["grant-1"]);
    // What the edit adds reaches SpiceDB only once its rows are committed.
    expect(steps).toEqual(["commit", "project"]);
  });

  test("keeps the grant's access when the edit names none, without resolving anything", async () => {
    vi.mocked(writeMcpGrant).mockResolvedValue({ before: stored(), after: stored() });

    await editMcpGrant({
      userId: USER_ID,
      clientId: CLIENT_ID,
      expectedUpdatedAt: OPENED_AT,
      grant: { permissions: {} },
      isDashboardViewer: false,
    });

    expect(narrowMcpGrantAccess).not.toHaveBeenCalled();
    expect(writeMcpGrant).toHaveBeenCalledWith(tx, expect.objectContaining({ access: undefined }));
  });

  test("refuses an organization or workspace the user can't select, and writes nothing", async () => {
    vi.mocked(narrowMcpGrantAccess).mockResolvedValue({ status: "unavailable", field: "workspaceIds" });

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {}, access: { access: "workspaces", workspaceIds: ["ws-foreign"] } },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "selection_unavailable", field: "workspaceIds" });
    expect(writeMcpGrant).not.toHaveBeenCalled();
    expect(projectMcpGrants).not.toHaveBeenCalled();
  });

  test("is not_found without a grant, before reading the consent", async () => {
    vi.mocked(lockMcpGrant).mockResolvedValue(null);

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {} },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "not_found" });
    expect(readConsentedScopes).not.toHaveBeenCalled();
    expect(writeMcpGrant).not.toHaveBeenCalled();
  });

  test("is not_found for a grant whose consent is gone, or whose client is gone", async () => {
    vi.mocked(readConsentedScopes).mockResolvedValue(null);
    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {} },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "not_found" });

    tx.oauthClient.findUnique.mockResolvedValue(null);
    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {} },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "not_found" });
    expect(writeMcpGrant).not.toHaveBeenCalled();
  });

  test("caps a skipConsent client's grant by its registered scopes, without a consent", async () => {
    tx.oauthClient.findUnique.mockResolvedValue({ scopes: ["surveys:read"], skipConsent: true });

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: { surveys: "write" } },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "beyond_scopes" });
    expect(readConsentedScopes).not.toHaveBeenCalled();
  });

  test("refuses permissions above the consented scopes, before touching SpiceDB", async () => {
    vi.mocked(readConsentedScopes).mockResolvedValue(["surveys:read"]);

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: { surveys: "write" }, access: { access: "all" } },
        isDashboardViewer: false,
      })
    ).resolves.toEqual({ status: "beyond_scopes" });
    expect(narrowMcpGrantAccess).not.toHaveBeenCalled();
    expect(writeMcpGrant).not.toHaveBeenCalled();
  });

  test("refuses a Dashboard viewer what only a member could give", async () => {
    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: { surveys: "write" } },
        isDashboardViewer: true,
      })
    ).resolves.toEqual({ status: "beyond_scopes" });
  });

  test("repairs the grant durably and rethrows when the save fails after the narrowing", async () => {
    vi.mocked(narrowMcpGrantAccess).mockResolvedValue({ status: "ok", access: { access: "all" } });
    const failure = new Error("commit failed");
    vi.mocked(writeMcpGrant).mockRejectedValue(failure);

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {}, access: { access: "all" } },
        isDashboardViewer: false,
      })
    ).rejects.toBe(failure);
    expect(repairMcpGrantsAfterFailedSave).toHaveBeenCalledWith(["grant-1"]);
  });

  test("rethrows a failure before any grant was locked without repairing", async () => {
    const failure = new Error("pool exhausted");
    vi.mocked(lockMcpGrant).mockRejectedValue(failure);

    await expect(
      editMcpGrant({
        userId: USER_ID,
        clientId: CLIENT_ID,
        expectedUpdatedAt: OPENED_AT,
        grant: { permissions: {} },
        isDashboardViewer: false,
      })
    ).rejects.toBe(failure);
    expect(repairMcpGrantsAfterFailedSave).not.toHaveBeenCalled();
    expect(projectMcpGrants).not.toHaveBeenCalled();
  });
});
