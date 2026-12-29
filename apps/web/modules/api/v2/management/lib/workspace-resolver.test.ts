import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeyPermission } from "@formbricks/database/prisma";
import { can } from "@/lib/authorization";
import { findWorkspaceByIdOrLegacyEnvId } from "@/lib/utils/resolve-client-id";
import { MAX_WORKSPACE_ID_LENGTH } from "@/modules/api/v2/types/workspace-id-alias";
import { invalidIdIssue, resolveBodyIdsV2 } from "./workspace-resolver";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  findWorkspaceByIdOrLegacyEnvId: vi.fn(),
}));

const ORG = "clorgattacker00000000000";
const OTHER_ORG = "clorgvictim0000000000000";
const WORKSPACE = "clworkspaceown0000000000";
const OTHER_WORKSPACE = "clworkspacevictim0000000";
const MISSING_WORKSPACE = "clworkspacemissing000000";
const LEGACY_ENV = "clegacyenvironment000000";

const auth = (organizationId: string, workspaceId: string, permission: ApiKeyPermission) => ({
  type: "apiKey" as const,
  apiKeyId: "api-key-1",
  organizationId,
  organizationAccess: { accessControl: { read: false, write: false } },
  workspacePermissions: [{ workspaceId, workspaceName: "Test Workspace", permission }],
});

const managerKey = auth(ORG, WORKSPACE, ApiKeyPermission.manage);

describe("resolveBodyIdsV2", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(can).mockResolvedValue(false);
  });

  test.each([
    ["neither field", {}],
    ["null workspaceId and no alias", { workspaceId: null }],
    ["an empty alias", { environmentId: "" }],
    // The alias schema reads a non-string alias as absent (`workspaceIdOrAliasFields`).
    ["a non-string alias", { environmentId: { startsWith: "c" } }],
  ])("returns bad_request for %s, without a lookup", async (_label, body) => {
    const result = await resolveBodyIdsV2(body, managerKey, "POST");

    expect(result).toEqual({
      ok: false,
      error: {
        type: "bad_request",
        details: [{ field: "workspaceId", issue: "workspaceId must be provided" }],
      },
    });
    expect(findWorkspaceByIdOrLegacyEnvId).not.toHaveBeenCalled();
  });

  // ENG-8286: the resolver runs on the raw body, before the route's schema, so an object here used to reach
  // Prisma as a filter and a number, array or boolean made Prisma throw (500).
  test.each([
    ["workspaceId", "a prefix filter", { startsWith: "c" }],
    ["workspaceId", "a range filter", { gte: "a", lte: "z" }],
    ["workspaceId", "a match-anything filter", { not: "x" }],
    ["workspaceId", "an empty filter", {}],
    ["workspaceId", "a number", 123],
    ["workspaceId", "an array", [WORKSPACE]],
    ["workspaceId", "a boolean", true],
    ["workspaceId", "an empty string", ""],
    ["workspaceId", "a string with characters no ID has", "ws-1; DROP"],
    ["workspaceId", "an ID past the length cap", "c".repeat(MAX_WORKSPACE_ID_LENGTH + 1)],
    ["environmentId", "an alias string that is not an ID", "env-OLD"],
  ])("returns unprocessable_entity for %s as %s, without a lookup", async (field, _label, value) => {
    const result = await resolveBodyIdsV2({ [field]: value }, managerKey, "POST");

    expect(result).toEqual({
      ok: false,
      error: {
        type: "unprocessable_entity",
        details: [{ field, issue: invalidIdIssue(field as "workspaceId") }],
      },
    });
    expect(findWorkspaceByIdOrLegacyEnvId).not.toHaveBeenCalled();
  });

  test("checks workspaceId and ignores the alias when both are sent", async () => {
    const result = await resolveBodyIdsV2(
      { workspaceId: { startsWith: "c" }, environmentId: LEGACY_ENV },
      managerKey,
      "POST"
    );

    expect(result).toMatchObject({ ok: false, error: { type: "unprocessable_entity" } });
    expect(findWorkspaceByIdOrLegacyEnvId).not.toHaveBeenCalled();
  });

  test("accepts an ID at the length cap", async () => {
    const atCap = "c".repeat(MAX_WORKSPACE_ID_LENGTH);
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce(null);

    await resolveBodyIdsV2({ workspaceId: atCap }, managerKey, "POST");

    expect(findWorkspaceByIdOrLegacyEnvId).toHaveBeenCalledWith(atCap);
  });

  test("returns not_found when the workspace does not exist", async () => {
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce(null);

    const result = await resolveBodyIdsV2({ workspaceId: MISSING_WORKSPACE }, managerKey, "POST");

    expect(result).toEqual({
      ok: false,
      error: { type: "not_found", details: [{ field: "workspaceId", issue: "workspace not found" }] },
    });
  });

  // ENG-1749 defense-in-depth: a permission row for a workspace in another organization must not grant
  // access, even if the central permission check would accept it. ENG-8286: and the answer must be the
  // same as for a missing workspace, or it tells the key that the other tenant's ID exists.
  test("answers a workspace in another organization exactly as a missing one", async () => {
    vi.mocked(can).mockResolvedValue(true);
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce(null);
    const missing = await resolveBodyIdsV2({ workspaceId: MISSING_WORKSPACE }, managerKey, "POST");

    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce({
      id: OTHER_WORKSPACE,
      organizationId: OTHER_ORG,
    });
    // The key carries an (illegitimate) manage permission on the other organization's workspace.
    const otherTenant = await resolveBodyIdsV2(
      { workspaceId: OTHER_WORKSPACE },
      auth(ORG, OTHER_WORKSPACE, ApiKeyPermission.manage),
      "POST"
    );

    expect(otherTenant).toEqual(missing);
    expect(otherTenant).toMatchObject({ ok: false, error: { type: "not_found" } });
    expect(can).not.toHaveBeenCalled();
  });

  test("returns forbidden when the key lacks permission for an in-org workspace", async () => {
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce({ id: WORKSPACE, organizationId: ORG });

    const result = await resolveBodyIdsV2(
      { workspaceId: WORKSPACE },
      auth(ORG, WORKSPACE, ApiKeyPermission.read), // read cannot POST (needs write)
      "POST"
    );

    expect(result).toEqual({ ok: false, error: { type: "forbidden" } });
  });

  test("resolves the workspaceId for a same-org workspace the key can access", async () => {
    vi.mocked(can).mockResolvedValueOnce(true);
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValueOnce({ id: WORKSPACE, organizationId: ORG });

    const result = await resolveBodyIdsV2({ workspaceId: WORKSPACE }, managerKey, "POST");

    expect(result).toEqual({ ok: true, data: { workspaceId: WORKSPACE } });
    expect(findWorkspaceByIdOrLegacyEnvId).toHaveBeenCalledWith(WORKSPACE);
  });

  test("resolves a legacy environment ID sent as the alias, or as workspaceId", async () => {
    vi.mocked(can).mockResolvedValue(true);
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValue({ id: WORKSPACE, organizationId: ORG });

    for (const body of [{ environmentId: LEGACY_ENV }, { workspaceId: LEGACY_ENV }]) {
      expect(await resolveBodyIdsV2(body, managerKey, "POST")).toEqual({
        ok: true,
        data: { workspaceId: WORKSPACE },
      });
    }
    expect(findWorkspaceByIdOrLegacyEnvId).toHaveBeenCalledWith(LEGACY_ENV);
  });
});
