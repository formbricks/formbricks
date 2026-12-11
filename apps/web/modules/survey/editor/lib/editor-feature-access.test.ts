import { describe, expect, test } from "vitest";
import { FEATURES, type TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";
import { getEditorFeatureAccess } from "./editor-feature-access";

const mapWith = (overrides: Partial<Record<keyof TFeatureAccessMap, "on" | "upsell" | "hidden">>) =>
  ({
    ...Object.fromEntries(FEATURES.map((feature) => [feature, "hidden"])),
    ...overrides,
  }) as TFeatureAccessMap;

describe("getEditorFeatureAccess", () => {
  test("keeps spam protection for sale when reCAPTCHA is configured", () => {
    const access = getEditorFeatureAccess(mapWith({ "spam-protection": "upsell" }), {
      isRecaptchaConfigured: true,
    });

    expect(access["spam-protection"]).toBe("upsell");
  });

  test("hides spam protection without reCAPTCHA, even when it is for sale or included", () => {
    expect(
      getEditorFeatureAccess(mapWith({ "spam-protection": "upsell" }), { isRecaptchaConfigured: false })[
        "spam-protection"
      ]
    ).toBe("hidden");
    expect(
      getEditorFeatureAccess(mapWith({ "spam-protection": "on" }), { isRecaptchaConfigured: false })[
        "spam-protection"
      ]
    ).toBe("hidden");
  });

  test("leaves every other feature as the lookup answered", () => {
    const access = getEditorFeatureAccess(
      mapWith({ contacts: "upsell", "follow-ups": "on", "custom-css": "upsell" }),
      { isRecaptchaConfigured: false }
    );

    expect(access.contacts).toBe("upsell");
    expect(access["follow-ups"]).toBe("on");
    expect(access["custom-css"]).toBe("upsell");
    expect(access["quota-management"]).toBe("hidden");
  });
});
