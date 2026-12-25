import { describe, expect, test, vi } from "vitest";
import { generateMetadata as getFeedbackSettingsMetadata } from "@/app/(app)/organizations/[organizationId]/settings/feedback-datasets/page";
import { generateMetadata as getTeamAccessMetadata } from "@/app/(app)/workspaces/[workspaceId]/settings/workspace/teams/page";
import { generateMetadata as getFeedbackMetadata } from "@/app/(app)/workspaces/[workspaceId]/unify/metadata";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { getFeatureAccess } from "./feature-access";
import { workspaceFeatureMetadata } from "./feature-metadata";

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));
vi.mock("@/modules/ee/feedback-directory/page", () => ({ FeedbackDirectoriesPage: vi.fn() }));
vi.mock("@/modules/ee/teams/workspace-teams/page", () => ({ WorkspaceTeams: vi.fn() }));
vi.mock("@/modules/workspaces/lib/utils", () => ({
  getWorkspaceAuth: () => Promise.resolve({ organization: { id: "org_1" } }),
}));
vi.mock("@/modules/ee/creatives/lib/access", () => ({ getCreativesAccess: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dashboards-page-auth", () => ({
  getDashboardsPageAuth: () => Promise.resolve({ organizationId: "viewer_org" }),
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

    const metadata = await getTeamAccessMetadata({ params: Promise.resolve({ workspaceId: "ws_1" }) });

    expect(metadata.title).toBe(title);
  });
});

describe("Feedback Data metadata", () => {
  test.each([
    ["hidden", { title: "common.page_not_found" }],
    ["on", {}],
  ] as const)(
    "matches workspace and organization titles when Feedback Datasets are %s",
    async (access, expected) => {
      vi.mocked(getFeatureAccess).mockImplementation((organizationId, feature) =>
        Promise.resolve(organizationId === "org_1" && feature === "feedback-directories" ? access : "on")
      );

      const workspace = await getFeedbackMetadata({ params: Promise.resolve({ workspaceId: "ws_1" }) });
      const settings = await getFeedbackSettingsMetadata({
        params: Promise.resolve({ organizationId: "org_1" }),
      });

      expect(workspace).toEqual(expected);
      expect(settings).toEqual(expected);
    }
  );
});

describe("workspaceFeatureMetadata", () => {
  const props = { params: Promise.resolve({ workspaceId: "ws_1" }) };

  test("keeps the inherited title for a Dashboard Viewer with dashboard access", async () => {
    vi.mocked(getFeatureAccess).mockImplementation((organizationId, feature) =>
      Promise.resolve(organizationId === "viewer_org" && feature === "dashboards" ? "on" : "hidden")
    );

    await expect(workspaceFeatureMetadata("dashboards")(props)).resolves.toEqual({});
  });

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
