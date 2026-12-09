import { describe, expect, test } from "vitest";
import {
  getAIUnavailableAction,
  getAIUnavailableMessage,
  getAIUnavailableMessageForErrorCode,
} from "./availability";

// Echoing the key back keeps the assertions about *which* string each input resolves to, without
// pinning the English wording.
const t = (key: string) => key;

describe("getAIUnavailableAction", () => {
  test("sends people to organization settings when AI is switched off", () => {
    expect(getAIUnavailableAction("not_enabled", "org-1", "on")).toEqual({
      href: "/organizations/org-1/settings/general",
      type: "enable_ai",
    });
  });

  // ADR 0070: an offer only while the feature is for sale. The upsell itself (UpsellInline) picks
  // Billing or the License page and the member variant.
  test("upsells when AI smart tools are for sale", () => {
    expect(getAIUnavailableAction("not_in_plan", "org-1", "upsell")).toEqual({ type: "upsell" });
  });

  test("offers nothing when AI smart tools are Hidden, as for a contract without them", () => {
    expect(getAIUnavailableAction("not_in_plan", "org-1", "hidden")).toBeUndefined();
  });

  test("offers no action for reasons the user cannot resolve themselves", () => {
    expect(getAIUnavailableAction("instance_not_configured", "org-1", "upsell")).toBeUndefined();
    expect(getAIUnavailableAction("read_only", "org-1", "upsell")).toBeUndefined();
    expect(getAIUnavailableAction(undefined, "org-1", "upsell")).toBeUndefined();
  });
});

describe("getAIUnavailableMessage", () => {
  test("resolves one shared message per reason", () => {
    expect(getAIUnavailableMessage("not_in_plan", t)).toBe("common.ai_unavailable.not_in_plan");
    expect(getAIUnavailableMessage("not_enabled", t)).toBe("common.ai_unavailable.not_enabled");
    expect(getAIUnavailableMessage("instance_not_configured", t)).toBe(
      "common.ai_unavailable.instance_not_configured"
    );
    expect(getAIUnavailableMessage("read_only", t)).toBe("common.ai_unavailable.read_only");
  });

  test("falls back to the generic message when the reason is unknown", () => {
    expect(getAIUnavailableMessage(undefined, t)).toBe("common.ai_unavailable.unknown");
  });
});

describe("getAIUnavailableMessageForErrorCode", () => {
  // A request can fail for the same reasons the page-load gate catches, so the two paths must agree
  // rather than each keeping their own wording.
  test("maps the AI-unavailable server codes onto the reason copy", () => {
    expect(getAIUnavailableMessageForErrorCode("ai_features_not_enabled", t)).toBe(
      getAIUnavailableMessage("not_in_plan", t)
    );
    expect(getAIUnavailableMessageForErrorCode("ai_smart_tools_disabled", t)).toBe(
      getAIUnavailableMessage("not_enabled", t)
    );
    expect(getAIUnavailableMessageForErrorCode("ai_instance_not_configured", t)).toBe(
      getAIUnavailableMessage("instance_not_configured", t)
    );
  });

  test("returns undefined for codes the caller must handle itself", () => {
    expect(getAIUnavailableMessageForErrorCode("ai_quota_exceeded", t)).toBeUndefined();
    expect(getAIUnavailableMessageForErrorCode("ai_output_too_long", t)).toBeUndefined();
    expect(getAIUnavailableMessageForErrorCode("", t)).toBeUndefined();
    expect(getAIUnavailableMessageForErrorCode(undefined, t)).toBeUndefined();
  });
});
