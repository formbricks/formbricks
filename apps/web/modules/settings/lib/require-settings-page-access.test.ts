import { redirect } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { assertCan } from "@/lib/authorization";
import { authorizationCoordinator } from "@/lib/authorization/coordinator";
import { requireSettingsPageAccess } from "./require-settings-page-access";

vi.mock("@/lib/authorization/coordinator", () => ({ authorizationCoordinator: { can: vi.fn() } }));

const actor = { type: "user", id: "user-1" } as const;
const organization = { type: "organization", id: "org-1" } as const;
const assertManage = () => assertCan(actor, "organization.manage", organization);

describe("requireSettingsPageAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("redirects a member denied access to brand kit settings to their organization's general settings", async () => {
    vi.mocked(authorizationCoordinator.can).mockResolvedValue(false);

    await requireSettingsPageAccess(organization.id, assertManage);

    expect(redirect).toHaveBeenCalledExactlyOnceWith("/organizations/org-1/settings/general");
  });

  test("allows a manager to continue without redirecting", async () => {
    vi.mocked(authorizationCoordinator.can).mockResolvedValue(true);

    await requireSettingsPageAccess(organization.id, assertManage);

    expect(redirect).not.toHaveBeenCalled();
  });

  test("propagates an authorization service failure", async () => {
    const failure = new Error("authorization unavailable");
    vi.mocked(authorizationCoordinator.can).mockRejectedValue(failure);

    await expect(requireSettingsPageAccess(organization.id, assertManage)).rejects.toBe(failure);
    expect(redirect).not.toHaveBeenCalled();
  });
});
