import { describe, expect, test } from "vitest";
import { getExplainerPlayback, getUpsellAction } from "./upsell";

describe("getUpsellAction", () => {
  test("an owner on Cloud gets 'Upgrade to Pro', leading to Billing in the app", () => {
    expect(
      getUpsellAction({ organizationId: "org_1", isFormbricksCloud: true, isOwnerOrManager: true })
    ).toEqual({ type: "upgrade-to-pro", href: "/organizations/org_1/settings/billing" });
  });

  test("a manager on a self-hosted instance gets 'Get a Pro license', leading to the License page", () => {
    expect(
      getUpsellAction({ organizationId: "org_2", isFormbricksCloud: false, isOwnerOrManager: true })
    ).toEqual({ type: "get-pro-license", href: "/organizations/org_2/settings/enterprise" });
  });

  test.each([true, false])(
    "a member who is not an owner or manager gets no button (Cloud: %s)",
    (isFormbricksCloud) => {
      expect(
        getUpsellAction({ organizationId: "org_1", isFormbricksCloud, isOwnerOrManager: false })
      ).toEqual({ type: "ask-owner-or-manager" });
    }
  );
});

describe("getExplainerPlayback", () => {
  test("waits on the first frame until the card is scrolled into view", () => {
    expect(getExplainerPlayback({ prefersReducedMotion: false, hasEnteredView: false })).toBe("waiting");
  });

  test("plays once the card has entered the view", () => {
    expect(getExplainerPlayback({ prefersReducedMotion: false, hasEnteredView: true })).toBe("playing");
  });

  test.each([true, false])(
    "shows the final frame with reduced motion on, in view or not (in view: %s)",
    (hasEnteredView) => {
      expect(getExplainerPlayback({ prefersReducedMotion: true, hasEnteredView })).toBe("final-frame");
    }
  );
});
