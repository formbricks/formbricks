/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { describe, expect, test } from "vitest";
import { FEATURES, type TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";
import {
  FeatureUpsellProvider,
  type TFeatureUpsellContext,
  useFeatureAccess,
  useFeatureUpsellContext,
  useOptionalFeatureAccess,
} from "./feature-upsell-context";

const featureAccess = Object.fromEntries(
  FEATURES.map((feature) => [feature, feature === "contacts" ? "upsell" : "on"])
) as TFeatureAccessMap;

const value: TFeatureUpsellContext = {
  featureAccess,
  organizationId: "org-1",
  isFormbricksCloud: true,
  isOwnerOrManager: true,
};

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(FeatureUpsellProvider, { value }, children);

describe("feature upsell context", () => {
  test("reads the feature's access from the nearest provider", () => {
    const { result } = renderHook(() => useFeatureAccess("contacts"), { wrapper });
    expect(result.current).toBe("upsell");
  });

  test("hands the whole context to a control that makes its own upsell", () => {
    const { result } = renderHook(() => useFeatureUpsellContext(), { wrapper });
    expect(result.current).toBe(value);
  });

  test("fails with a clear error when a control that needs the access has no provider", () => {
    expect(() => renderHook(() => useFeatureAccess("contacts"))).toThrow(
      "useFeatureUpsellContext must be used within a FeatureUpsellProvider"
    );
  });

  test("the optional read answers undefined outside a provider, for controls shared beyond surveys", () => {
    const { result } = renderHook(() => useOptionalFeatureAccess("custom-links-in-surveys"));
    expect(result.current).toBeUndefined();
  });
});
