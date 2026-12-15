import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  createV3ContactDirectory,
  patchV3ContactDirectory,
} from "@/app/api/v3/contact-directories/lib/operations";
import { buildV3AuditLog, queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemConflict } from "@/app/api/v3/lib/response";
import {
  WRITE_SCOPES,
  WRITE_TOOLS,
  call,
  contactDirectoryId,
  oauthAuthInfo,
  organizationId,
  resetContactDirectoryMocks,
  textOf,
} from "@/modules/mcp/tools/__fixtures__/contact-directories";
import {
  ZMcpCreateContactDirectoryInput,
  ZMcpUpdateContactDirectoryInput,
} from "./contact-directory-schemas";

vi.mock("@/app/api/v3/contact-directories/lib/operations", () => ({
  listV3ContactDirectories: vi.fn(),
  getV3ContactDirectory: vi.fn(),
  createV3ContactDirectory: vi.fn(),
  patchV3ContactDirectory: vi.fn(),
  archiveV3ContactDirectory: vi.fn(),
  restoreV3ContactDirectory: vi.fn(),
}));

vi.mock("@/app/api/v3/contact-directories/lib/workspace-link-operations", () => ({
  linkV3ContactDirectoryWorkspace: vi.fn(),
  unlinkV3ContactDirectoryWorkspace: vi.fn(),
  listV3ContactDirectoryTargetedSurveys: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/audit", () => ({
  buildV3AuditLog: vi.fn(),
  queueV3AuditLog: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(resetContactDirectoryMocks);

describe.each(Object.entries(WRITE_TOOLS))(
  "%s",
  (name, { input, operation, expectedArgs, audit, scopes }) => {
    const writeScopes = scopes ?? WRITE_SCOPES;

    test("runs its operation as the caller and audits the success", async () => {
      const result = await call(name, input, oauthAuthInfo(writeScopes));
      expect(result.isError, textOf(result)).toBeUndefined();
      expect(operation).toHaveBeenCalledTimes(1);
      expect(vi.mocked(operation).mock.calls[0][0]).toMatchObject({
        ...expectedArgs,
        authentication: { user: { id: "user_1" } },
        instance: "/api/mcp",
      });
      expect(buildV3AuditLog).toHaveBeenCalledWith(
        expect.anything(),
        audit.action,
        audit.targetType,
        expect.any(String)
      );
      expect(vi.mocked(queueV3AuditLog).mock.calls.at(-1)?.[0]).toMatchObject({ status: "success" });
    });

    test("audits a refused attempt as a failure", async () => {
      await call(name, input, oauthAuthInfo(["organization:read"]));
      expect(buildV3AuditLog).toHaveBeenCalledWith(
        expect.anything(),
        audit.action,
        audit.targetType,
        expect.any(String)
      );
      expect(vi.mocked(queueV3AuditLog).mock.calls.at(-1)?.[0]).toMatchObject({ status: "failure" });
    });

    test("is refused with only organization:read", async () => {
      const result = await call(name, input, oauthAuthInfo(["organization:read", "audience:write"]));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("organization:write");
      expect(operation).not.toHaveBeenCalled();
    });

    test("is not permitted when the grant holds Contact directories at Read", async () => {
      const result = await call(
        name,
        input,
        oauthAuthInfo(writeScopes, { contactDirectories: "read", surveys: "write" })
      );
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("Contact directories: Write");
      expect(operation).not.toHaveBeenCalled();
    });

    test("is not permitted on a grant that selects workspaces (ADR 0042)", async () => {
      const result = await call(
        name,
        input,
        oauthAuthInfo(writeScopes, { contactDirectories: "write", surveys: "write" }, "workspaces")
      );
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("Not permitted");
      expect(operation).not.toHaveBeenCalled();
    });

    test("relays the operation's conflict unchanged", async () => {
      vi.mocked(operation).mockResolvedValue(
        problemConflict("r", "taken", "/api/mcp", { code: "contact_directory_name_taken" })
      );
      const result = await call(name, input, oauthAuthInfo(writeScopes));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("contact_directory_name_taken");
    });
  }
);

describe("the write tools' input", () => {
  test("create passes workspaces on, and a body over the operation's rules never reaches it", async () => {
    const workspaceIds = ["clws000000000000000000001"];
    await call(
      "create_contact_directory",
      { organizationId, name: "A", matchingKey: "userId", workspaceIds },
      oauthAuthInfo(WRITE_SCOPES)
    );
    expect(vi.mocked(createV3ContactDirectory).mock.calls[0][0].body).toEqual({
      organizationId,
      name: "A",
      matchingKey: "userId",
      workspaceIds,
    });

    const blank = await call(
      "create_contact_directory",
      { organizationId, name: "   ", matchingKey: "email" },
      oauthAuthInfo(WRITE_SCOPES)
    );
    expect(blank.isError).toBe(true);
    expect(createV3ContactDirectory).toHaveBeenCalledTimes(1);
  });

  test("update passes expectedUpdatedAt on, and takes nothing but a name", async () => {
    const expectedUpdatedAt = "2026-11-20T14:12:00.000Z";
    await call(
      "update_contact_directory",
      { contactDirectoryId, name: "B", expectedUpdatedAt },
      oauthAuthInfo(WRITE_SCOPES)
    );
    expect(vi.mocked(patchV3ContactDirectory).mock.calls[0][0].body).toEqual({
      name: "B",
      expectedUpdatedAt,
    });

    for (const extra of [{ isArchived: true }, { matchingKey: "userId" }, { workspaceIds: [] }]) {
      expect(
        ZMcpUpdateContactDirectoryInput.safeParse({ contactDirectoryId, name: "B", ...extra }).success
      ).toBe(false);
    }
    expect(ZMcpUpdateContactDirectoryInput.safeParse({ contactDirectoryId }).success).toBe(false);
  });

  test("create refuses unknown arguments and a matching key it doesn't know", () => {
    const base = { organizationId, name: "A", matchingKey: "email" };
    expect(ZMcpCreateContactDirectoryInput.safeParse({ ...base, isArchived: false }).success).toBe(false);
    expect(ZMcpCreateContactDirectoryInput.safeParse({ ...base, matchingKey: "phone" }).success).toBe(false);
  });
});
