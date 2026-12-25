import { prisma } from "@/lib/__mocks__/database";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import { can } from "@/lib/authorization";
import { getBillingFallbackPath } from "@/lib/membership/navigation";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import { getOrganization } from "@/lib/organization/service";
import { getUser } from "@/lib/user/service";
import { canUserNavigateWorkspace } from "@/lib/workspace/auth";
import { getWorkspace } from "@/lib/workspace/service";
import { getSession } from "@/modules/auth/lib/session";
import { getEnterpriseLicense } from "@/modules/ee/license-check/lib/license";
import { getAccessControlPermission } from "@/modules/ee/license-check/lib/utils";
import { getWorkspacePermissionByUserId } from "@/modules/ee/teams/lib/roles";
import { workspaceRelationRow } from "./__fixtures__/workspace-relation-row";
import { getWorkspaceAuth, getWorkspaceLayoutData } from "./utils";

// ENG-7993: the workspace layout and the page's getWorkspaceAuth run in the same request. The page reuses
// the layout's request-cached read instead of loading the same rows again through getWorkspace,
// getOrganization and getMembershipByUserIdOrganizationId, and still makes every access decision itself.
// The access gates one by one are covered in utils.test.ts.

const mocks = vi.hoisted(() => ({
  // Stands in for React's per-request `cache()` store: cleared before each test, so a test is one request.
  requestCache: new Map<unknown, Map<string, unknown>>(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
// A memoizing `cache()`, as React's is within one request: same function and arguments, same promise.
vi.mock("react", () => ({
  cache:
    (fn: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      const calls = mocks.requestCache.get(fn) ?? new Map<string, unknown>();
      mocks.requestCache.set(fn, calls);
      const key = JSON.stringify(args);
      if (!calls.has(key)) calls.set(key, fn(...args));
      return calls.get(key);
    },
}));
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
vi.mock("@/lingodotdev/server", () => ({ getTranslate: vi.fn(() => Promise.resolve((key: string) => key)) }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dashboard-viewer-access", () => ({
  getDashboardViewerWorkspaceState: vi.fn(() => Promise.resolve("none")),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getAccessControlPermission: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/license", () => ({ getEnterpriseLicense: vi.fn() }));
vi.mock("@/modules/ee/teams/lib/roles", () => ({ getWorkspacePermissionByUserId: vi.fn() }));

// The shared database mock resets it before each test. The rows are the selected fields only, which
// Prisma's full-row return type does not accept, hence the one cast here.
const mockWorkspaceRow = (row: unknown) => prisma.workspace.findUnique.mockResolvedValue(row as never);

// Real cuid2s, because getWorkspaceLayoutData validates them.
const workspaceId = "cl9ebqhxk00003b600tymydho";
const organizationId = "cl9ebqhxk00013b60vqhmydho";
const userId = "cl9ebqhxk00023b60kzlmydho";
const billingFallbackPath = `/organizations/${organizationId}/settings/enterprise`;

const primeRequest = (role: TOrganizationRole) => {
  mockWorkspaceRow(workspaceRelationRow({ workspaceId, organizationId, userId, role }));
  vi.mocked(getSession).mockResolvedValue({ user: { id: userId }, expires: new Date(0).toISOString() });
  vi.mocked(getUser, { partial: true }).mockResolvedValue({ id: userId });
  vi.mocked(canUserNavigateWorkspace).mockResolvedValue(true);
  vi.mocked(getAccessControlPermission).mockResolvedValue(false);
  vi.mocked(getEnterpriseLicense, { partial: true }).mockResolvedValue({ active: false });
  vi.mocked(can).mockResolvedValue(true);
  vi.mocked(getWorkspacePermissionByUserId).mockResolvedValue("readWrite");
  vi.mocked(getBillingFallbackPath).mockReturnValue(billingFallbackPath);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(redirect).mockReset();
  mocks.requestCache.clear();
});

const expectNoSeparateLoaders = () => {
  expect(getWorkspace).not.toHaveBeenCalled();
  expect(getOrganization).not.toHaveBeenCalled();
  expect(getMembershipByUserIdOrganizationId).not.toHaveBeenCalled();
};

describe("getWorkspaceAuth after the workspace layout in the same request (ENG-7993)", () => {
  test("reads the workspace, organization and membership once for the layout and the page", async () => {
    primeRequest("member");

    const layout = await getWorkspaceLayoutData(workspaceId, userId);
    const auth = await getWorkspaceAuth(workspaceId);

    expect(prisma.workspace.findUnique).toHaveBeenCalledTimes(1);
    expectNoSeparateLoaders();
    expect(auth.workspace).toEqual(layout.workspace);
    expect(auth.currentUserMembership).toEqual(layout.membership);
    expect(auth.isReadOnly).toBe(false);
  });

  // The layout only asks the navigation question; the page must still ask `workspace.read` itself.
  test("still denies a member the layout let through when workspace.read is refused", async () => {
    primeRequest("member");
    vi.mocked(can).mockResolvedValue(false);

    await getWorkspaceLayoutData(workspaceId, userId);
    await expect(getWorkspaceAuth(workspaceId)).rejects.toThrow("NEXT_NOT_FOUND");

    expect(can).toHaveBeenCalledWith({ type: "user", id: userId }, "workspace.read", {
      type: "workspace",
      id: workspaceId,
    });
  });

  test("still sends a billing member the layout let through to the billing screens", async () => {
    primeRequest("billing");

    await getWorkspaceLayoutData(workspaceId, userId);
    await getWorkspaceAuth(workspaceId);

    expect(redirect).toHaveBeenCalledWith(billingFallbackPath);
  });

  test("still sends a Dashboard viewer the layout let through to the dashboards", async () => {
    primeRequest("dashboard_viewer");
    vi.mocked(redirect).mockImplementation(() => {
      throw new Error("NEXT_REDIRECT");
    });

    await getWorkspaceLayoutData(workspaceId, userId);
    await expect(getWorkspaceAuth(workspaceId)).rejects.toThrow("NEXT_REDIRECT");

    expect(redirect).toHaveBeenCalledWith(`/workspaces/${workspaceId}/dashboards`);
    expect(can).not.toHaveBeenCalled();
  });
});

describe("getWorkspaceAuth without the workspace layout (ENG-7993)", () => {
  // A route handler or another page calls it alone; it reads what it needs itself, in one query.
  test("reads the workspace, organization and membership in one query", async () => {
    primeRequest("member");

    const auth = await getWorkspaceAuth(workspaceId);

    expect(prisma.workspace.findUnique).toHaveBeenCalledTimes(1);
    expectNoSeparateLoaders();
    expect(auth.organization).toMatchObject({ id: organizationId });
  });

  test("still 404s for an organization member without a membership row", async () => {
    primeRequest("member");
    mockWorkspaceRow(workspaceRelationRow({ workspaceId, organizationId, userId, role: null }));

    await expect(getWorkspaceAuth(workspaceId)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(can).not.toHaveBeenCalled();
  });
});
