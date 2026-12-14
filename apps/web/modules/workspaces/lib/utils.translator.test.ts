import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthenticationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { can } from "@/lib/authorization";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import { getOrganization } from "@/lib/organization/service";
import { getUser } from "@/lib/user/service";
import { canUserNavigateWorkspace } from "@/lib/workspace/auth";
import { getWorkspace } from "@/lib/workspace/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSession } from "@/modules/auth/lib/session";
import { getEnterpriseLicense } from "@/modules/ee/license-check/lib/license";
import { getAccessControlPermission } from "@/modules/ee/license-check/lib/utils";
import { getWorkspacePermissionByUserId } from "@/modules/ee/teams/lib/roles";
import { getWorkspaceAuth, getWorkspaceLayoutData } from "./utils";

// getTranslate builds a new i18next instance per call (and resolves the user's locale first), and both
// helpers only need it to word an error that almost never happens. The success path must not wait for it;
// the error branches keep their translated messages (ENG-7990). The access gates themselves are covered
// in utils.test.ts.

const mocks = vi.hoisted(() => ({ workspaceFindUnique: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("react", () => ({ cache: (fn: (...args: unknown[]) => unknown) => fn }));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findUnique: mocks.workspaceFindUnique } } }));
vi.mock("@/lib/workspace/service", () => ({ getWorkspace: vi.fn() }));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/workspace/auth", () => ({ canUserNavigateWorkspace: vi.fn() }));
vi.mock("@/lib/user/service", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({
  getOrganization: vi.fn(),
  getMonthlyOrganizationResponseCount: vi.fn(),
}));
vi.mock("@/lib/membership/service", () => ({ getMembershipByUserIdOrganizationId: vi.fn() }));
vi.mock("@/lib/membership/navigation", () => ({ getBillingFallbackPath: vi.fn() }));
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: vi.fn(async () => (key: string) => `translated:${key}`),
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dashboard-viewer-access", () => ({
  getDashboardViewerWorkspaceState: vi.fn(async () => "none"),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getAccessControlPermission: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/license", () => ({ getEnterpriseLicense: vi.fn() }));
vi.mock("@/modules/ee/teams/lib/roles", () => ({ getWorkspacePermissionByUserId: vi.fn() }));

// Real cuid2s, because getWorkspaceLayoutData validates them.
const workspaceId = "cl9ebqhxk00003b600tymydho";
const organizationId = "cl9ebqhxk00013b60vqhmydho";
const userId = "cl9ebqhxk00023b60kzlmydho";

const session = { user: { id: userId }, expires: new Date(0).toISOString() };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSession).mockResolvedValue(session);
});

describe("getWorkspaceAuth translator (ENG-7990)", () => {
  beforeEach(() => {
    vi.mocked(getWorkspace, { partial: true }).mockResolvedValue({ id: workspaceId, organizationId });
    vi.mocked(getOrganization, { partial: true }).mockResolvedValue({ id: organizationId });
    vi.mocked(getMembershipByUserIdOrganizationId).mockResolvedValue({
      role: "owner",
      organizationId,
      userId,
      accepted: true,
    });
    vi.mocked(can).mockResolvedValue(true);
    vi.mocked(getWorkspacePermissionByUserId).mockResolvedValue(null);
  });

  test("resolves an admitted member without creating a translator", async () => {
    const result = await getWorkspaceAuth(workspaceId);

    expect(result.isOwner).toBe(true);
    expect(getTranslate).not.toHaveBeenCalled();
  });

  test("throws the translated not-authenticated error when there is no session", async () => {
    vi.mocked(getSession).mockResolvedValue(null);

    await expect(getWorkspaceAuth(workspaceId)).rejects.toThrow(
      new AuthenticationError("translated:common.not_authenticated")
    );
  });

  test("throws the translated organization-not-found error when the organization is missing", async () => {
    vi.mocked(getOrganization).mockResolvedValue(null);

    const error = await getWorkspaceAuth(workspaceId).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ResourceNotFoundError);
    expect(error).toHaveProperty("message", "translated:common.organization not found");
  });
});

describe("getWorkspaceLayoutData translator (ENG-7990)", () => {
  beforeEach(() => {
    vi.mocked(getUser, { partial: true }).mockResolvedValue({ id: userId });
    vi.mocked(canUserNavigateWorkspace).mockResolvedValue(true);
    vi.mocked(getAccessControlPermission).mockResolvedValue(false);
    vi.mocked(getWorkspacePermissionByUserId).mockResolvedValue("read");
    vi.mocked(getEnterpriseLicense, { partial: true }).mockResolvedValue({ active: false });
    mocks.workspaceFindUnique.mockResolvedValue({
      id: workspaceId,
      defaultBrandKit: { styling: { allowStyleOverwrite: true }, logo: null },
      organizationId,
      organization: {
        id: organizationId,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        name: "Org",
        billing: { stripeCustomerId: null, limits: {}, usageCycleAnchor: null, stripe: null },
        isAISmartToolsEnabled: false,
        whitelabel: null,
        memberships: [{ userId, role: "member" }],
      },
    });
  });

  test("resolves the layout data without creating a translator", async () => {
    const data = await getWorkspaceLayoutData(workspaceId, userId);

    expect(data.workspace.id).toBe(workspaceId);
    expect(getTranslate).not.toHaveBeenCalled();
  });

  test("throws the translated not-authenticated error when there is no session", async () => {
    vi.mocked(getSession).mockResolvedValue(null);

    await expect(getWorkspaceLayoutData(workspaceId, userId)).rejects.toThrow(
      new AuthenticationError("translated:common.not_authenticated")
    );
  });

  test("throws the translated not-authenticated error when the user no longer exists", async () => {
    vi.mocked(getUser).mockResolvedValue(null);

    await expect(getWorkspaceLayoutData(workspaceId, userId)).rejects.toThrow(
      new AuthenticationError("translated:common.not_authenticated")
    );
  });

  test("keeps the untranslated message for a session that belongs to another user", async () => {
    vi.mocked(getSession).mockResolvedValue({ ...session, user: { id: "cl9ebqhxk00043b60kzlmydho" } });

    await expect(getWorkspaceLayoutData(workspaceId, userId)).rejects.toThrow(
      new AuthenticationError("User ID mismatch with session")
    );
    expect(getTranslate).not.toHaveBeenCalled();
  });
});
