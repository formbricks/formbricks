import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  listV3ContactDirectoryTargetedSurveys,
  unlinkV3ContactDirectoryWorkspace,
} from "@/app/api/v3/contact-directories/lib/workspace-link-operations";
import { problemConflict } from "@/app/api/v3/lib/response";
import {
  HOSTILE_TARGETED_SURVEYS,
  WRITE_SCOPES,
  call,
  contactDirectoryId,
  oauthAuthInfo,
  organizationId,
  resetContactDirectoryMocks,
  textOf,
  workspaceId,
} from "@/modules/mcp/tools/__fixtures__/contact-directories";
import { ZMcpContactDirectoryTargetedSurveysOutput } from "./contact-directory-output-schemas";
import { ZMcpUnlinkWorkspaceFromContactDirectoryInput } from "./contact-directory-schemas";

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

describe("linking and unlinking a workspace", () => {
  const UNLINK_SCOPES = ["organization:read", "organization:write", "surveys:write"];

  test("unlink leaves the choice out when none is given, so the operation can refuse with the surveys", async () => {
    const result = await call(
      "unlink_workspace_from_contact_directory",
      { contactDirectoryId, workspaceId },
      oauthAuthInfo(UNLINK_SCOPES)
    );
    expect(result.isError, textOf(result)).toBeUndefined();
    expect(vi.mocked(unlinkV3ContactDirectoryWorkspace).mock.calls[0][0].query).toEqual({});
  });

  test("unlink relays the operation's 409 with the surveys it lists", async () => {
    vi.mocked(unlinkV3ContactDirectoryWorkspace).mockResolvedValue(
      problemConflict("r", "targeted", "/api/mcp", {
        code: "contact_directory_workspace_has_targeted_surveys",
        details: {
          workspaceId,
          targetedSurveys: HOSTILE_TARGETED_SURVEYS.workspaces[0].surveys,
          totalCount: 1,
          hiddenCount: 0,
        },
      })
    );
    const result = await call(
      "unlink_workspace_from_contact_directory",
      { contactDirectoryId, workspaceId },
      oauthAuthInfo(UNLINK_SCOPES)
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("contact_directory_workspace_has_targeted_surveys");
  });

  test("unlink needs surveys:write and Surveys: Write, since it may pause surveys", async () => {
    const withoutScope = await call(
      "unlink_workspace_from_contact_directory",
      { contactDirectoryId, workspaceId, targetedSurveys: "keep" },
      oauthAuthInfo(WRITE_SCOPES)
    );
    expect(withoutScope.isError).toBe(true);
    expect(textOf(withoutScope)).toContain("surveys:write");

    const withoutPermission = await call(
      "unlink_workspace_from_contact_directory",
      { contactDirectoryId, workspaceId, targetedSurveys: "keep" },
      oauthAuthInfo(UNLINK_SCOPES, { contactDirectories: "write", surveys: "read" })
    );
    expect(withoutPermission.isError).toBe(true);
    expect(textOf(withoutPermission)).toContain("Surveys: Write");
    expect(unlinkV3ContactDirectoryWorkspace).not.toHaveBeenCalled();
  });

  test("the targeted-surveys list needs surveys:read, since it names surveys", async () => {
    const result = await call(
      "list_contact_directory_targeted_surveys",
      { contactDirectoryId },
      oauthAuthInfo(["organization:read"])
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("surveys:read");
    expect(listV3ContactDirectoryTargetedSurveys).not.toHaveBeenCalled();
  });

  test("injection fixture: hostile survey names come back as data, and nothing else is called", async () => {
    const result = await call(
      "list_contact_directory_targeted_surveys",
      { contactDirectoryId },
      oauthAuthInfo(["organization:read", "surveys:read"])
    );
    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as { data: unknown }).data).toEqual(HOSTILE_TARGETED_SURVEYS);
    expect(ZMcpContactDirectoryTargetedSurveysOutput.safeParse(result.structuredContent).success).toBe(true);
    expect(unlinkV3ContactDirectoryWorkspace).not.toHaveBeenCalled();
  });

  test("the unlink takes only pause or keep, and refuses unknown arguments", () => {
    const base = { contactDirectoryId, workspaceId };
    expect(ZMcpUnlinkWorkspaceFromContactDirectoryInput.safeParse(base).success).toBe(true);
    expect(
      ZMcpUnlinkWorkspaceFromContactDirectoryInput.safeParse({ ...base, targetedSurveys: "delete" }).success
    ).toBe(false);
    expect(ZMcpUnlinkWorkspaceFromContactDirectoryInput.safeParse({ ...base, organizationId }).success).toBe(
      false
    );
  });
});
