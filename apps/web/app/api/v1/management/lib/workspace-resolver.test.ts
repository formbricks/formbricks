import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { can } from "@/lib/authorization";
import { findWorkspaceByIdOrLegacyEnvId } from "@/lib/utils/resolve-client-id";
import { resolveBodyIds } from "./workspace-resolver";

vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  findWorkspaceByIdOrLegacyEnvId: vi.fn(),
}));

const ORG = "clorgown0000000000000000";
const WORKSPACE = "clworkspaceown0000000000";

const authentication: TAuthenticationApiKey = {
  type: "apiKey",
  apiKeyId: "api-key-1",
  organizationId: ORG,
  organizationAccess: { accessControl: { read: false, write: false } },
  workspacePermissions: [],
};

describe("resolveBodyIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Only `null` answered 500 before the guard; the other rows already found no ID and answered 400.
  test.each([null, [], ["x"], "workspace", 1, true])(
    "answers a body of %j with 400 and looks nothing up",
    async (body) => {
      const result = await resolveBodyIds(body as unknown as Record<string, unknown>, authentication, "POST");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.response.status).toBe(400);
      expect(findWorkspaceByIdOrLegacyEnvId).not.toHaveBeenCalled();
      expect(can).not.toHaveBeenCalled();
    }
  );

  test("resolves the key's own workspace", async () => {
    vi.mocked(findWorkspaceByIdOrLegacyEnvId).mockResolvedValue({
      id: WORKSPACE,
      organizationId: ORG,
    });
    vi.mocked(can).mockResolvedValue(true);

    const result = await resolveBodyIds({ environmentId: WORKSPACE }, authentication, "POST");

    expect(result).toEqual({
      ok: true,
      body: { environmentId: WORKSPACE, workspaceId: WORKSPACE },
      alreadyAuthorized: true,
    });
  });
});
