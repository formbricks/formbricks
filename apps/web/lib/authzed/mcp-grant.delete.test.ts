import {
  GRANT_ID,
  clientMocks,
  relationship,
  schemaMissingMcpGrant,
  workspaces,
  writtenUpdates,
} from "./__mocks__/mcp-grant-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getAuthzedClient } from "./client";
import { isAuthzedEnabled } from "./config";
import { AUTHZED_ERROR_CODES, AuthzedError } from "./errors";
import { deleteMcpGrantRelationshipsBeforeCommit, removeDeletedMcpGrantRelationships } from "./mcp-grant";
import { queueAuthzedOutboxEvents } from "./outbox-repository";

describe("deleteMcpGrantRelationshipsBeforeCommit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAuthzedEnabled).mockReturnValue(true);
    vi.mocked(getAuthzedClient).mockReturnValue(
      clientMocks as unknown as ReturnType<typeof getAuthzedClient>
    );
    clientMocks.writeRelationships.mockResolvedValue(undefined);
    vi.mocked(queueAuthzedOutboxEvents).mockResolvedValue(undefined);
  });

  test("queues the grant's repair before it deletes, so a process exit before the commit leaves one", async () => {
    const steps: string[] = [];
    vi.mocked(queueAuthzedOutboxEvents).mockImplementation((targetType, ids) => {
      steps.push(`queued ${targetType} ${ids.join(",")}`);
      return Promise.resolve();
    });
    clientMocks.writeRelationships.mockImplementation(() => {
      steps.push("deleted");
      return Promise.resolve();
    });

    await deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), { access: "all" });

    expect(steps).toEqual([`queued mcp_grant ${GRANT_ID}`, "deleted"]);
  });

  test("deletes nothing when the repair can't be queued", async () => {
    const outage = new Error("database unavailable");
    vi.mocked(queueAuthzedOutboxEvents).mockRejectedValue(outage);

    await expect(deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), { access: "all" })).rejects.toBe(
      outage
    );
    expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
  });

  test("deletes only what the narrowing drops, and never touches anything", async () => {
    await deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-keep", "ws-drop"), {
      access: "workspaces",
      workspaceIds: ["ws-keep", "ws-add"],
    });

    expect(writtenUpdates()).toEqual([
      { operation: "delete", relationship: relationship("workspace", "ws-drop") },
    ]);
  });

  test("deletes the old selection when the mode changes", async () => {
    await deleteMcpGrantRelationshipsBeforeCommit(
      { id: GRANT_ID, access: "organizations", organizationIds: ["org-1"] },
      { access: "workspaces", workspaceIds: ["ws-1"] }
    );

    expect(writtenUpdates()).toEqual([
      { operation: "delete", relationship: relationship("organization", "org-1") },
    ]);
  });

  test("writes nothing for a widening or a grant that was All access", async () => {
    await deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), {
      access: "workspaces",
      workspaceIds: ["ws-1", "ws-2"],
    });
    await deleteMcpGrantRelationshipsBeforeCommit(
      { id: GRANT_ID, access: "all" },
      {
        access: "workspaces",
        workspaceIds: ["ws-1"],
      }
    );

    expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
    expect(queueAuthzedOutboxEvents).not.toHaveBeenCalled();
  });

  test("does nothing with AuthZed off", async () => {
    vi.mocked(isAuthzedEnabled).mockReturnValue(false);

    await deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), { access: "all" });

    expect(getAuthzedClient).not.toHaveBeenCalled();
  });

  test("throws a SpiceDB failure so the caller's transaction rolls back", async () => {
    const outage = new AuthzedError({
      attempts: 3,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      operation: "write_relationships",
      retryable: true,
    });
    clientMocks.writeRelationships.mockRejectedValue(outage);

    await expect(deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), { access: "all" })).rejects.toBe(
      outage
    );
  });

  test("tolerates the previous release's schema, which never held these relationships", async () => {
    clientMocks.writeRelationships.mockRejectedValue(schemaMissingMcpGrant());

    await expect(
      deleteMcpGrantRelationshipsBeforeCommit(workspaces("ws-1"), { access: "all" })
    ).resolves.toBeUndefined();
  });
});

describe("removeDeletedMcpGrantRelationships", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAuthzedEnabled).mockReturnValue(true);
    vi.mocked(getAuthzedClient).mockReturnValue(
      clientMocks as unknown as ReturnType<typeof getAuthzedClient>
    );
    clientMocks.writeRelationships.mockResolvedValue(undefined);
  });

  test("deletes every relationship the deleted grants' access implied, in one write", async () => {
    await expect(
      removeDeletedMcpGrantRelationships([
        { id: GRANT_ID, access: "organizations", organizationIds: ["org-1", "org-2"] },
        { id: "grant-b", access: "all" },
        { id: "grant-c", access: "workspaces", workspaceIds: ["ws-1"] },
      ])
    ).resolves.toEqual({ passes: 1, status: "projected" });

    expect(clientMocks.writeRelationships).toHaveBeenCalledTimes(1);
    expect(writtenUpdates()).toEqual([
      { operation: "delete", relationship: relationship("organization", "org-1") },
      { operation: "delete", relationship: relationship("organization", "org-2") },
      { operation: "delete", relationship: relationship("workspace", "ws-1", "grant-c") },
    ]);
  });

  test("reports a SpiceDB failure instead of throwing: the deleted rows already ended the access", async () => {
    clientMocks.writeRelationships.mockRejectedValue(
      new AuthzedError({
        attempts: 3,
        code: AUTHZED_ERROR_CODES.UNAVAILABLE,
        operation: "write_relationships",
        retryable: true,
      })
    );

    await expect(
      removeDeletedMcpGrantRelationships([{ id: GRANT_ID, access: "workspaces", workspaceIds: ["ws-1"] }])
    ).resolves.toMatchObject({ status: "failed", code: AUTHZED_ERROR_CODES.UNAVAILABLE });
  });

  test("writes nothing for grants that selected nothing", async () => {
    await removeDeletedMcpGrantRelationships([{ id: GRANT_ID, access: "all" }]);

    expect(clientMocks.writeRelationships).not.toHaveBeenCalled();
  });
});
