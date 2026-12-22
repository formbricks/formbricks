import {
  apiKey,
  authorize,
  directoryId,
  organizationId,
  recordId,
  userPrincipal,
  workspaceA,
  workspaceB,
} from "./__mocks__/feedback-records-gateway-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { can } from "@/lib/authorization";
import { getFeedbackDirectoryAuthContext } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { getFeedbackRecordTenant } from "./service";

describe("feedbackRecordsGatewayAuthorizer", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
      organizationId,
      // The directory is shared: workspace A ingests records, workspace B also has access.
      workspaceIds: [workspaceA, workspaceB],
      isArchived: false,
    });
    vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(true);
    vi.mocked(getFeedbackRecordTenant).mockResolvedValue({ data: { tenantId: directoryId }, error: null });
    vi.mocked(can).mockResolvedValue(true);
  });

  // ENG-1770: records in a shared directory carry no workspace, so a workspace permission cannot
  // authorize changing or deleting them — only the organization role can.
  describe("session principal", () => {
    test.each([
      ["delete", "DELETE", `/api/v3/feedbackRecords/${recordId}`],
      ["update", "PATCH", `/api/v3/feedbackRecords/${recordId}`],
      ["bulkDelete", "DELETE", `/api/v3/feedbackRecords?tenant_id=${directoryId}`],
    ])(
      "%s requires an organization owner or manager, with no workspace fallback",
      async (_op, method, path) => {
        const decision = await authorize(method, path, userPrincipal);

        expect(decision.status).toBe("allow");
        expect(can).toHaveBeenLastCalledWith({ type: "user", id: "user-1" }, "organization.manage", {
          type: "organization",
          id: organizationId,
        });
      }
    );

    test("denies a delete when the caller is not an organization owner or manager", async () => {
      vi.mocked(can).mockResolvedValue(false);

      const decision = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expect(decision.status).toBe("deny");
      expect(decision.status === "deny" && decision.response.status).toBe(403);
    });

    test("keeps reads open to workspace members of any workspace sharing the directory", async () => {
      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expect(decision.status).toBe("allow");
      expect(can).toHaveBeenLastCalledWith({ type: "user", id: "user-1" }, "feedbackDirectory.read", {
        type: "feedbackDirectory",
        id: directoryId,
      });
    });

    test("keeps creating records open to workspace readWrite members", async () => {
      const decision = await authorize("POST", "/api/v3/feedbackRecords", userPrincipal, {
        tenant_id: directoryId,
      });

      expect(decision.status).toBe("allow");
      expect(can).toHaveBeenLastCalledWith({ type: "user", id: "user-1" }, "feedbackDirectory.write", {
        type: "feedbackDirectory",
        id: directoryId,
      });
    });
  });

  // An API key has no organization role, so the owners/managers rule above cannot apply to it. It gets
  // the equivalent instead: it may mutate only a directory that is not shared, where its workspace
  // permission unambiguously covers every record present (ENG-2189). Deletes additionally require
  // `manage`, matching DELETE everywhere else in the API (ENG-2083).
  describe("api key principal", () => {
    const workspaceWriteKey = apiKey({
      workspacePermissions: [{ workspaceId: workspaceB, workspaceName: "B", permission: "write" }],
    });
    const workspaceManageKey = apiKey({
      workspacePermissions: [{ workspaceId: workspaceB, workspaceName: "B", permission: "manage" }],
    });
    const otherOrgWriteKey = apiKey({
      organizationId: "clorg987654321098765432109",
      workspacePermissions: [{ workspaceId: workspaceB, workspaceName: "B", permission: "write" }],
    });

    // The directory from `beforeEach` is shared between workspace A and workspace B, so a key scoped to
    // B cannot be shown to own the records A's surveys ingested.
    test.each([
      ["delete", "DELETE", `/api/v3/feedbackRecords/${recordId}`],
      ["update", "PATCH", `/api/v3/feedbackRecords/${recordId}`],
      ["bulkDelete", "DELETE", `/api/v3/feedbackRecords?tenant_id=${directoryId}`],
    ])(
      "refuses %s for a workspace-scoped key in a shared directory (ENG-2189)",
      async (_op, method, path) => {
        const decision = await authorize(method, path, workspaceManageKey);

        expect(decision.status).toBe("deny");
        expect(decision.status === "deny" && decision.response.status).toBe(403);
      }
    );

    test("allows the same key to mutate once the directory belongs to one workspace only", async () => {
      vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
        organizationId,
        workspaceIds: [workspaceB],
        isArchived: false,
      });

      const deleted = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, workspaceManageKey);
      const updated = await authorize("PATCH", `/api/v3/feedbackRecords/${recordId}`, workspaceManageKey);

      expect(deleted.status).toBe("allow");
      expect(updated.status).toBe("allow");
    });

    // ENG-2083: DELETE is reserved for `manage` everywhere else in the API, and record deletion is
    // unrecoverable. `write` is enough to update, but not to delete.
    test("refuses a delete at write even in a sole-workspace directory (ENG-2083)", async () => {
      vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
        organizationId,
        workspaceIds: [workspaceB],
        isArchived: false,
      });

      const deleted = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, workspaceWriteKey);
      const bulkDeleted = await authorize(
        "DELETE",
        `/api/v3/feedbackRecords?tenant_id=${directoryId}`,
        workspaceWriteKey
      );
      const updated = await authorize("PATCH", `/api/v3/feedbackRecords/${recordId}`, workspaceWriteKey);

      expect(deleted.status).toBe("deny");
      // bulkDelete moved write -> manage alongside the single delete, so it must move with it.
      expect(bulkDeleted.status).toBe("deny");
      expect(updated.status).toBe("allow");
    });

    // Runs against the shared directory from `beforeEach`, so it also pins that ENG-2189 did not
    // over-reach into reads and creates.
    test("allows a workspace write key to create and read records", async () => {
      const created = await authorize("POST", "/api/v3/feedbackRecords", workspaceWriteKey, {
        tenant_id: directoryId,
      });
      const read = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, workspaceWriteKey);

      expect(created.status).toBe("allow");
      expect(read.status).toBe("allow");
    });

    // The cross-organization guard has to hold on reads as well as mutations, so it cannot be dropped
    // on one path without a failure here.
    test("refuses a key from another organization, on a mutation and on a read alike", async () => {
      const deleted = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, otherOrgWriteKey);
      const read = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, otherOrgWriteKey);

      expect(deleted.status).toBe("deny");
      expect(deleted.status === "deny" && deleted.response.status).toBe(403);
      expect(read.status).toBe("deny");
    });
  });
});
