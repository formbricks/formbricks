import { beforeEach, describe, expect, test, vi } from "vitest";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import { getCreativesAccess } from "./access";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsCreativesEnabled: vi.fn() }));

const organizationId = "clorg123456789012345678901";
const workspaceId = "clws1234567890123456789012";
const target = { organizationId, workspaceId };

describe("getCreativesAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getIsCreativesEnabled).mockResolvedValue(false);
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(organizationId);
  });

  test("is full when the organization has Creatives", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValue(true);

    expect(await getCreativesAccess(target)).toBe("full");
    expect(getIsCreativesEnabled).toHaveBeenCalledWith(organizationId);
  });

  // No wind-down: a self-hosted licence without Creatives hides them, like a Cloud plan without them,
  // whether or not the workspace already has some.
  test("is none when the organization doesn't have Creatives", async () => {
    expect(await getCreativesAccess(target)).toBe("none");
  });

  test("looks the organization up when only the workspace is given", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValue(true);

    expect(await getCreativesAccess(workspaceId)).toBe("full");
    expect(getOrganizationIdFromWorkspaceId).toHaveBeenCalledWith(workspaceId);
    expect(getIsCreativesEnabled).toHaveBeenCalledWith(organizationId);
  });
});
