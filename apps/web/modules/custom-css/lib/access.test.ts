import { beforeEach, describe, expect, test, vi } from "vitest";
import { can } from "@/lib/authorization";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { canWriteWorkspaceCustomCss, getCustomCssPlanAllowed } from "./access";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ isFeatureOn: vi.fn() }));

const workspace = { workspaceId: "ws_1", organizationId: "org_1" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getCustomCssPlanAllowed", () => {
  test("is the organization's custom CSS entitlement", async () => {
    vi.mocked(isFeatureOn).mockResolvedValue(false);
    await expect(getCustomCssPlanAllowed("org_1")).resolves.toBe(false);
    expect(isFeatureOn).toHaveBeenCalledWith("org_1", "custom-css");
  });
});

describe("canWriteWorkspaceCustomCss", () => {
  test("a user needs organization manage — owners and managers, not a team's workspace manage", async () => {
    vi.mocked(can).mockResolvedValue(true);

    await expect(canWriteWorkspaceCustomCss({ type: "user", id: "user_1" }, workspace)).resolves.toBe(true);
    expect(can).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "organization.manage", {
      type: "organization",
      id: "org_1",
    });
  });

  test("members and billing users are refused", async () => {
    vi.mocked(can).mockResolvedValue(false);
    await expect(canWriteWorkspaceCustomCss({ type: "user", id: "member" }, workspace)).resolves.toBe(false);
  });

  // The CSS is the Workspace default kit's, which other workspaces may share (ADR-0067): a key needs the
  // rule that manages kits (ENG-7670), Access Control write on the organization, not a workspace grant.
  test("an API key needs Access Control write on the organization; workspace manage is not enough", async () => {
    vi.mocked(can).mockImplementation((_actor, action) =>
      Promise.resolve(action === "organization.manage_access")
    );

    await expect(canWriteWorkspaceCustomCss({ type: "apiKey", id: "key_ac" }, workspace)).resolves.toBe(true);
    expect(can).toHaveBeenCalledWith({ type: "apiKey", id: "key_ac" }, "organization.manage_access", {
      type: "organization",
      id: "org_1",
    });

    vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(action === "workspace.manage"));
    await expect(canWriteWorkspaceCustomCss({ type: "apiKey", id: "key_manage" }, workspace)).resolves.toBe(
      false
    );
  });

  test("no principal is no write", async () => {
    await expect(canWriteWorkspaceCustomCss(null, workspace)).resolves.toBe(false);
    expect(can).not.toHaveBeenCalled();
  });
});
