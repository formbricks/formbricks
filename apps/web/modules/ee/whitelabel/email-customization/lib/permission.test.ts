import { beforeEach, describe, expect, test, vi } from "vitest";
import { OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getOrganization } from "@/lib/organization/service";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { checkWhiteLabelPermission } from "./permission";

vi.mock("@/lib/organization/service", () => ({ getOrganization: vi.fn() }));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ isFeatureOn: vi.fn() }));

describe("checkWhiteLabelPermission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("throws when the organization does not exist", async () => {
    vi.mocked(getOrganization).mockResolvedValue(null);

    await expect(checkWhiteLabelPermission("org-1")).rejects.toThrow(ResourceNotFoundError);
    expect(isFeatureOn).not.toHaveBeenCalled();
  });

  test("throws when the license does not include the feature", async () => {
    vi.mocked(getOrganization).mockResolvedValue({ id: "org-1" } as Awaited<
      ReturnType<typeof getOrganization>
    >);
    vi.mocked(isFeatureOn).mockResolvedValue(false);

    await expect(checkWhiteLabelPermission("org-1")).rejects.toThrow(
      new OperationNotAllowedError("White label is not allowed for this organization")
    );
  });

  test("resolves when the organization exists and the feature is licensed", async () => {
    vi.mocked(getOrganization).mockResolvedValue({ id: "org-1" } as Awaited<
      ReturnType<typeof getOrganization>
    >);
    vi.mocked(isFeatureOn).mockResolvedValue(true);

    await expect(checkWhiteLabelPermission("org-1")).resolves.toBeUndefined();
    expect(isFeatureOn).toHaveBeenCalledWith("org-1", "whitelabel");
  });
});
