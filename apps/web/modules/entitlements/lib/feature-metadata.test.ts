import { describe, expect, test, vi } from "vitest";
import { generateMetadata } from "@/app/(app)/workspaces/[workspaceId]/settings/workspace/teams/page";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { getFeatureAccess } from "./feature-access";
import { workspaceFeatureMetadata } from "./feature-metadata";

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));
vi.mock("@/modules/ee/teams/workspace-teams/page", () => ({ WorkspaceTeams: vi.fn() }));
vi.mock("@/modules/workspaces/lib/utils", () => ({
  getWorkspaceAuth: () => Promise.resolve({ organization: { id: "org_1" } }),
}));
vi.mock("@/modules/ee/creatives/lib/access", () => ({ getCreativesAccess: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dashboards-page-auth", () => ({
  getDashboardsPageAuth: () => Promise.resolve({ organizationId: "org_1" }),
}));
vi.mock("@/modules/organization/lib/utils", () => ({
  getOrganizationAuth: () => Promise.resolve({ organization: { id: "org_1" } }),
}));
vi.mock("./feature-access", () => ({ getFeatureAccess: vi.fn() }));

describe("Team access metadata", () => {
  test.each([
    ["hidden", "common.page_not_found"],
    ["on", "common.team_access"],
  ] as const)("uses the matching title when access is %s", async (access, title) => {
    vi.mocked(getFeatureAccess).mockImplementation((_organizationId, feature) =>
      Promise.resolve(feature === "rbac" ? access : "on")
    );

    const metadata = await generateMetadata({ params: Promise.resolve({ workspaceId: "ws_1" }) });

    expect(metadata.title).toBe(title);
  });
});

describe("workspaceFeatureMetadata", () => {
  const props = { params: Promise.resolve({ workspaceId: "ws_1" }) };

  test.each([
    ["none", "common.page_not_found"],
    ["full", "common.creatives"],
  ] as const)("uses the Creatives route's %s access for its title", async (access, title) => {
    vi.mocked(getCreativesAccess).mockResolvedValue(access);

    const metadata = await workspaceFeatureMetadata("creatives", "common.creatives")(props);

    expect(metadata.title).toBe(title);
  });

  test("leaves the inherited title alone on an Upsell page", async () => {
    vi.mocked(getFeatureAccess).mockResolvedValue("upsell");

    await expect(workspaceFeatureMetadata("contacts")(props)).resolves.toEqual({});
  });
});
