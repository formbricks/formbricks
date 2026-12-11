import { notFound } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getFeatureAccess } from "./feature-access";
import { notFoundWhenFeatureHidden } from "./hidden-feature";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: vi.fn() }));
vi.mock("./feature-access", () => ({ getFeatureAccess: vi.fn() }));

describe("notFoundWhenFeatureHidden", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue("org_1");
  });

  test("answers not found when the workspace's organization has the feature Hidden", async () => {
    vi.mocked(getFeatureAccess).mockResolvedValue("hidden");

    await expect(notFoundWhenFeatureHidden("ws_1", "dashboards")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(getFeatureAccess).toHaveBeenCalledWith("org_1", "dashboards");
  });

  test.each(["on", "upsell"] as const)("lets the page render when the feature is %s", async (access) => {
    vi.mocked(getFeatureAccess).mockResolvedValue(access);

    await expect(notFoundWhenFeatureHidden("ws_1", "workflows")).resolves.toBeUndefined();
    expect(notFound).not.toHaveBeenCalled();
  });
});
