import { describe, expect, test } from "vitest";
import { getWorkspaceLimitAction } from "./workspace-limit-action";

const base = { organizationId: "org-1", isFormbricksCloud: true, isOwnerOrManager: true };

describe("getWorkspaceLimitAction", () => {
  test("Cloud Pro with a workspace to buy leads to Billing to add one", () => {
    expect(
      getWorkspaceLimitAction({
        ...base,
        addWorkspaceHref: "/organizations/org-1/settings/billing#workspaces",
      })
    ).toEqual({ type: "add-workspace", href: "/organizations/org-1/settings/billing#workspaces" });
  });

  test("without a workspace to buy, Cloud upsells Pro on Billing", () => {
    expect(getWorkspaceLimitAction(base)).toEqual({
      type: "upgrade-to-pro",
      href: "/organizations/org-1/settings/billing",
    });
  });

  test("a member who is not an owner or manager is asked to reach one, even where a workspace can be bought", () => {
    expect(
      getWorkspaceLimitAction({
        ...base,
        isOwnerOrManager: false,
        addWorkspaceHref: "/organizations/org-1/settings/billing#workspaces",
      })
    ).toEqual({ type: "ask-owner-or-manager" });
  });
});
