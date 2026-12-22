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
import { logger } from "@formbricks/logger";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getFeedbackDirectoryAuthContext } from "@/modules/ee/feedback-directory/lib/feedback-directory";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { getFeedbackRecordTenant } from "./service";

const otherDirectoryId = "clfe1234567890123456789012";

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

  // The Hub matches JSON keys case-insensitively and keeps the last of a repeated key, while this
  // authorizer reads exact keys. A body either side could read differently must never reach `can()`
  // (ENG-3658).
  describe("ambiguous request bodies", () => {
    const writeKey = apiKey({
      workspacePermissions: [{ workspaceId: workspaceA, workspaceName: "A", permission: "manage" }],
    });

    const expectRefusedBeforeAuthorization = (
      decision: Awaited<ReturnType<typeof authorize>>,
      message: string
    ) => {
      expect(decision.status).toBe("deny");
      expect(decision.status === "deny" && decision.response.status).toBe(400);
      expect(can).not.toHaveBeenCalled();
      expect(getFeedbackDirectoryAuthContext).not.toHaveBeenCalled();
      return expect(decision.status === "deny" && decision.response.text()).resolves.toBe(message);
    };

    test.each([
      ["create", "/api/v3/feedbackRecords"],
      ["semanticSearch", "/api/v3/feedbackRecords/search/semantic"],
    ])("%s refuses a case variant of tenant_id, whichever order the keys come in", async (_op, path) => {
      const variantLast = await authorize("POST", path, writeKey, {
        tenant_id: directoryId,
        TENANT_ID: otherDirectoryId,
      });
      await expectRefusedBeforeAuthorization(variantLast, "Ambiguous tenant_id");

      const variantFirst = await authorize("POST", path, writeKey, {
        Tenant_Id: otherDirectoryId,
        tenant_id: directoryId,
      });
      await expectRefusedBeforeAuthorization(variantFirst, "Ambiguous tenant_id");
    });

    test.each([
      ["a repeated tenant_id", `{"tenant_id":"${directoryId}","tenant_id":"${otherDirectoryId}"}`],
      ["a non-ASCII key", `{"tenant_id":"${directoryId}","tenant_\u0131d":"${otherDirectoryId}"}`],
      ["trailing data after the object", `{"tenant_id":"${directoryId}"}{"tenant_id":"${otherDirectoryId}"}`],
      ["a top-level array", `[{"tenant_id":"${directoryId}"}]`],
    ])("create refuses %s", async (_case, rawBody) => {
      const decision = await authorize("POST", "/api/v3/feedbackRecords", writeKey, rawBody);

      await expectRefusedBeforeAuthorization(decision, "Invalid request body");
    });

    test.each([
      [
        "case_variant_tenant_id",
        `{"tenant_id":"${directoryId}","TENANT_ID":"${otherDirectoryId}"}`,
        "TENANT_ID",
      ],
      ["duplicate_key", `{"tenant_id":"${directoryId}","tenant_id":"${otherDirectoryId}"}`, "tenant_id"],
      ["non_ascii_key", `{"tenant_id":"${directoryId}","tenant_\u0131d":"${otherDirectoryId}"}`, "tenant_"],
    ])(
      "logs the %s refusal by reason, never the caller's keys or directory ids",
      async (reason, rawBody, key) => {
        await authorize("POST", "/api/v3/feedbackRecords", writeKey, rawBody);

        expect(logger.warn).toHaveBeenCalledWith(
          { requestId: "req_1", operation: "create", reason },
          expect.any(String)
        );
        const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
        expect(logged).not.toContain(key);
        expect(logged).not.toContain(directoryId);
        expect(logged).not.toContain(otherDirectoryId);
      }
    );

    test("still authorizes a tenant_id nested keys merely resemble", async () => {
      const decision = await authorize("POST", "/api/v3/feedbackRecords", writeKey, {
        tenant_id: directoryId,
        metadata: { TENANT_ID: otherDirectoryId, tenant_id: otherDirectoryId },
      });

      expect(decision.status).toBe("allow");
      expect(can).toHaveBeenLastCalledWith({ type: "apiKey", id: "key-1" }, "feedbackDirectory.write", {
        type: "feedbackDirectory",
        id: directoryId,
      });
    });

    // The refusal comes before any principal-specific check, so it must hold for a session user too.
    test("refuses the same ambiguous body from a session principal", async () => {
      const decision = await authorize("POST", "/api/v3/feedbackRecords", userPrincipal, {
        tenant_id: directoryId,
        TENANT_ID: otherDirectoryId,
      });

      await expectRefusedBeforeAuthorization(decision, "Ambiguous tenant_id");
    });

    test.each([
      ["list", "GET"],
      ["bulkDelete", "DELETE"],
    ])("%s refuses a repeated tenant_id query parameter", async (_op, method) => {
      const decision = await authorize(
        method,
        `/api/v3/feedbackRecords?tenant_id=${directoryId}&tenant_id=${otherDirectoryId}`,
        writeKey
      );

      await expectRefusedBeforeAuthorization(decision, "Ambiguous tenant_id");
    });
  });

  test("denies everything for an archived directory", async () => {
    vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
      organizationId,
      workspaceIds: [workspaceA, workspaceB],
      isArchived: true,
    });

    const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

    expect(decision.status).toBe("deny");
    expect(can).not.toHaveBeenCalled();
  });

  // The directory-not-found guard — only the archived one is exercised above.
  test("denies everything when the directory cannot be resolved", async () => {
    vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue(null);

    const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

    expect(decision.status).toBe("deny");
    expect(decision.status === "deny" && decision.response.status).toBe(403);
  });

  test("assigns authenticated gateway checks to the feedback gateway rollout surface", async () => {
    await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

    expect(withAuthorizationSurface).toHaveBeenCalledWith("feedback_gateway", expect.any(Function));
  });

  test("does not put directory or record identifiers in authorization logs", async () => {
    await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(directoryId);
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(recordId);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(directoryId);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(recordId);
  });

  // ENG-2248: every refusal used to log the same bare line, so a cross-tenant probe looked exactly like
  // a member who lacks the permission. Each cause now carries its own reason.
  describe("denial reasons", () => {
    const expectDeniedWithReason = (
      decision: Awaited<ReturnType<typeof authorize>>,
      principalType: "user" | "apiKey",
      operation: string,
      reason: string
    ) => {
      expect(decision.status).toBe("deny");
      expect(logger.info).toHaveBeenCalledWith(
        { requestId: "req_1", principalType, operation, verdict: "deny", reason },
        "Feedback records gateway authorization denied"
      );
    };

    test("directory_not_found when the directory cannot be resolved", async () => {
      vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue(null);

      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expectDeniedWithReason(decision, "user", "retrieve", "directory_not_found");
    });

    test("directory_archived when the directory is archived", async () => {
      vi.mocked(getFeedbackDirectoryAuthContext).mockResolvedValue({
        organizationId,
        workspaceIds: [workspaceA],
        isArchived: true,
      });

      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expectDeniedWithReason(decision, "user", "retrieve", "directory_archived");
    });

    test("entitlement_missing when the organization lacks feedback directories", async () => {
      vi.mocked(getIsFeedbackDirectoriesEnabled).mockResolvedValue(false);

      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expectDeniedWithReason(decision, "user", "retrieve", "entitlement_missing");
    });

    test("organization_mismatch for an API key from another organization", async () => {
      const foreignKey = apiKey({
        organizationId: "clorg987654321098765432109",
        workspacePermissions: [{ workspaceId: workspaceA, workspaceName: "A", permission: "manage" }],
      });

      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, foreignKey);

      expectDeniedWithReason(decision, "apiKey", "retrieve", "organization_mismatch");
      expect(can).not.toHaveBeenCalled();
    });

    test("shared_directory_mutation for an API key changing records in a shared directory", async () => {
      const manageKey = apiKey({
        workspacePermissions: [{ workspaceId: workspaceB, workspaceName: "B", permission: "manage" }],
      });

      const decision = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, manageKey);

      expectDeniedWithReason(decision, "apiKey", "delete", "shared_directory_mutation");
    });

    test("insufficient_workspace_permission for an API key without a matching workspace permission", async () => {
      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, apiKey({}));

      expectDeniedWithReason(decision, "apiKey", "retrieve", "insufficient_workspace_permission");
    });

    test("insufficient_permission when the central evaluator refuses an API key", async () => {
      vi.mocked(can).mockResolvedValue(false);
      const readKey = apiKey({
        workspacePermissions: [{ workspaceId: workspaceA, workspaceName: "A", permission: "read" }],
      });

      const decision = await authorize("GET", `/api/v3/feedbackRecords/${recordId}`, readKey);

      expectDeniedWithReason(decision, "apiKey", "retrieve", "insufficient_permission");
    });

    test("insufficient_permission when the central evaluator refuses a session user", async () => {
      vi.mocked(can).mockResolvedValue(false);

      const decision = await authorize("DELETE", `/api/v3/feedbackRecords/${recordId}`, userPrincipal);

      expectDeniedWithReason(decision, "user", "delete", "insufficient_permission");
    });
  });

  test("propagates central evaluator failures instead of converting them to denial", async () => {
    vi.mocked(can).mockRejectedValue(new Error("evaluator unavailable"));

    await expect(authorize("GET", `/api/v3/feedbackRecords/${recordId}`, userPrincipal)).rejects.toThrow(
      "evaluator unavailable"
    );
  });
});
